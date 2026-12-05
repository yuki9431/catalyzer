package scraper

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"strings"
)

const (
	passkeyOrigin        = "https://account.bandainamcoid.com"
	passkeyCreateInitURL = "https://account-api.bandainamcoid.com/v3/passkey/create_init"
	passkeyCreateURL     = "https://account-api.bandainamcoid.com/v3/passkey/create"
	passkeyDeleteURL     = "https://account-api.bandainamcoid.com/v3/passkey/delete"
	loginInitURL         = "https://account-api.bandainamcoid.com/v3/login/init"
	loginPasskeyURL      = "https://account-api.bandainamcoid.com/v3/login/passkey"

	// パスキー設定画面の client_id。ログイン済みのSSOセッションで登録・削除する
	passkeyPortalClient = "idportal"

	// 削除成功時の遷移先。result: OK だけでは成功とみなさない
	passkeyEnd = "passkeyEnd"

	coseAlgES256 = -7

	flagUP = 0x01
	flagUV = 0x04
	flagAT = 0x40
)

var b64url = base64.RawURLEncoding

// ErrPasskeyLimit はバンダイナムコID のパスキー登録数が上限に達していることを示す
var ErrPasskeyLimit = errors.New("パスキーの登録数が上限")

// PasskeyCredential はサーバー側で保持するソフトウェアのパスキー
type PasskeyCredential struct {
	ID         []byte `json:"id"`
	PrivateKey []byte `json:"private_key"` // PKCS#8 DER
	UserHandle []byte `json:"user_handle"`
	RPID       string `json:"rp_id"`
}

type creationOptions struct {
	Challenge string `json:"challenge"`
	RP        struct {
		ID string `json:"id"`
	} `json:"rp"`
	User struct {
		ID string `json:"id"`
	} `json:"user"`
	PubKeyCredParams []struct {
		Alg int `json:"alg"`
	} `json:"pubKeyCredParams"`
	Attestation string `json:"attestation"`
}

type requestOptions struct {
	Challenge string `json:"challenge"`
	RPID      string `json:"rpId"`
}

type passkeyResponse struct {
	loginResponse
	MaxCount any `json:"max_count"`
	Data     struct {
		PasskeyID string          `json:"passkey_id"`
		Options   json.RawMessage `json:"options"`
		Passkeys  json.RawMessage `json:"passkey"`
	} `json:"data"`
}

// decodeOptions はサーバーが文字列(二重エンコードもある)またはオブジェクトで返す options を解く
func decodeOptions(raw json.RawMessage, v any) error {
	for i := 0; i < 2; i++ {
		var s string
		if err := json.Unmarshal(raw, &s); err != nil {
			break
		}
		raw = json.RawMessage(s)
	}
	if len(raw) == 0 || string(raw) == "null" {
		return errors.New("options が空")
	}
	return json.Unmarshal(raw, v)
}

func clientDataJSON(typ, challenge string) []byte {
	b, _ := json.Marshal(struct {
		Type        string `json:"type"`
		Challenge   string `json:"challenge"`
		Origin      string `json:"origin"`
		CrossOrigin bool   `json:"crossOrigin"`
	}{typ, challenge, passkeyOrigin, false})
	return b
}

// cborBytes / cborText / cborInt は CBOR の固定形だけを書く最小エンコーダ
func cborHead(major byte, n int) []byte {
	switch {
	case n < 24:
		return []byte{major<<5 | byte(n)}
	case n < 256:
		return []byte{major<<5 | 24, byte(n)}
	default:
		return []byte{major<<5 | 25, byte(n >> 8), byte(n)}
	}
}

func cborInt(n int) []byte {
	if n >= 0 {
		return cborHead(0, n)
	}
	return cborHead(1, -1-n)
}

func cborBytes(b []byte) []byte { return append(cborHead(2, len(b)), b...) }
func cborText(s string) []byte  { return append(cborHead(3, len(s)), s...) }

// coseKey は P-256 公開鍵を COSE_Key(EC2) にする。キーは CTAP2 の正準順
func coseKey(pub *ecdsa.PublicKey) ([]byte, error) {
	raw, err := pub.Bytes() // 0x04 || X || Y
	if err != nil {
		return nil, err
	}
	var b bytes.Buffer
	b.Write(cborHead(5, 5))
	b.Write(cborInt(1))
	b.Write(cborInt(2))
	b.Write(cborInt(3))
	b.Write(cborInt(coseAlgES256))
	b.Write(cborInt(-1))
	b.Write(cborInt(1))
	b.Write(cborInt(-2))
	b.Write(cborBytes(raw[1:33]))
	b.Write(cborInt(-3))
	b.Write(cborBytes(raw[33:65]))
	return b.Bytes(), nil
}

func authData(rpID string, flags byte, attested []byte) []byte {
	h := sha256.Sum256([]byte(rpID))
	b := append([]byte{}, h[:]...)
	b = append(b, flags, 0, 0, 0, 0) // signCount は 0 固定（非対応を示す）
	return append(b, attested...)
}

// newPasskey は creation options に応えて鍵を作り、送信用の credential JSON と保持用の鍵を返す
func newPasskey(opts creationOptions) (*PasskeyCredential, map[string]any, error) {
	supported := false
	for _, p := range opts.PubKeyCredParams {
		supported = supported || p.Alg == coseAlgES256
	}
	if !supported {
		return nil, nil, errors.New("ES256 が許可されていない")
	}
	userHandle, err := b64url.DecodeString(opts.User.ID)
	if err != nil {
		return nil, nil, fmt.Errorf("user.id の解読: %w", err)
	}
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, nil, err
	}
	credID := make([]byte, 32)
	if _, err = rand.Read(credID); err != nil {
		return nil, nil, err
	}

	attested := make([]byte, 16) // AAGUID はゼロ（attestation none）
	attested = binary.BigEndian.AppendUint16(attested, uint16(len(credID)))
	attested = append(attested, credID...)
	cose, err := coseKey(&key.PublicKey)
	if err != nil {
		return nil, nil, err
	}
	attested = append(attested, cose...)
	ad := authData(opts.RP.ID, flagUP|flagUV|flagAT, attested)

	var att bytes.Buffer
	att.Write(cborHead(5, 3))
	att.Write(cborText("fmt"))
	att.Write(cborText("none"))
	att.Write(cborText("attStmt"))
	att.Write(cborHead(5, 0))
	att.Write(cborText("authData"))
	att.Write(cborBytes(ad))

	pkcs8, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		return nil, nil, err
	}
	spki, err := x509.MarshalPKIXPublicKey(&key.PublicKey)
	if err != nil {
		return nil, nil, err
	}

	id := b64url.EncodeToString(credID)
	payload := map[string]any{
		"id": id, "rawId": id, "type": "public-key",
		"authenticatorAttachment": "platform",
		"clientExtensionResults":  map[string]any{},
		"response": map[string]any{
			"clientDataJSON":     b64url.EncodeToString(clientDataJSON("webauthn.create", opts.Challenge)),
			"attestationObject":  b64url.EncodeToString(att.Bytes()),
			"authenticatorData":  b64url.EncodeToString(ad),
			"transports":         []string{"internal"},
			"publicKeyAlgorithm": coseAlgES256,
			"publicKey":          b64url.EncodeToString(spki),
		},
	}
	return &PasskeyCredential{ID: credID, PrivateKey: pkcs8, UserHandle: userHandle, RPID: opts.RP.ID}, payload, nil
}

// assert は request options の challenge に署名した credential JSON を返す
func (p *PasskeyCredential) assert(opts requestOptions) (map[string]any, error) {
	if opts.RPID != "" && opts.RPID != p.RPID {
		return nil, fmt.Errorf("rpId が登録時と異なる: %s", opts.RPID)
	}
	k, err := x509.ParsePKCS8PrivateKey(p.PrivateKey)
	if err != nil {
		return nil, fmt.Errorf("秘密鍵の解読: %w", err)
	}
	key, ok := k.(*ecdsa.PrivateKey)
	if !ok {
		return nil, errors.New("秘密鍵が ECDSA ではない")
	}
	cd := clientDataJSON("webauthn.get", opts.Challenge)
	ad := authData(p.RPID, flagUP|flagUV, nil)
	h := sha256.Sum256(cd)
	digest := sha256.Sum256(append(append([]byte{}, ad...), h[:]...))
	sig, err := ecdsa.SignASN1(rand.Reader, key, digest[:])
	if err != nil {
		return nil, err
	}
	id := b64url.EncodeToString(p.ID)
	return map[string]any{
		"id": id, "rawId": id, "type": "public-key",
		"authenticatorAttachment": "platform",
		"clientExtensionResults":  map[string]any{},
		"response": map[string]any{
			"clientDataJSON":    b64url.EncodeToString(cd),
			"authenticatorData": b64url.EncodeToString(ad),
			"signature":         b64url.EncodeToString(sig),
			"userHandle":        b64url.EncodeToString(p.UserHandle),
		},
	}, nil
}

func envInfo() string { return `{"mobile":false,"platform":"macOS"}` }

func (c *Client) getPasskeyAPI(endpoint string, v url.Values) (passkeyResponse, error) {
	v.Set("cookie", c.jarCookieJSON())
	resp, err := c.httpGet(endpoint + "?" + v.Encode())
	if err != nil {
		return passkeyResponse{}, fmt.Errorf("認証APIの呼び出しに失敗: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()
	return c.parsePasskeyResponse(resp.Body)
}

func (c *Client) postPasskeyAPI(endpoint string, v url.Values) (passkeyResponse, error) {
	v.Set("cookie", c.jarCookieJSON())
	resp, err := c.HTTPClient.PostForm(endpoint, v)
	if err != nil {
		return passkeyResponse{}, fmt.Errorf("認証APIの呼び出しに失敗: %w", redactURLQuery(err))
	}
	defer func() { _ = resp.Body.Close() }()
	return c.parsePasskeyResponse(resp.Body)
}

func (c *Client) parsePasskeyResponse(r interface{ Read([]byte) (int, error) }) (passkeyResponse, error) {
	var buf bytes.Buffer
	if _, err := buf.ReadFrom(r); err != nil {
		return passkeyResponse{}, fmt.Errorf("認証APIの応答読み取りに失敗: %w", err)
	}
	var p passkeyResponse
	if err := json.Unmarshal(buf.Bytes(), &p); err != nil {
		return passkeyResponse{}, fmt.Errorf("認証APIの応答解析に失敗: %w", err)
	}
	c.applyLoginCookies(buf.Bytes())
	if p.Status != "" && p.Status != "OK" {
		if msg := p.InputError.ErrorMsg.Other; msg != "" {
			return p, fmt.Errorf("%w: %s", ErrLoginFailed, sanitizeSiteMessage(msg))
		}
		return p, fmt.Errorf("%w: result=%s", ErrLoginFailed, p.Status)
	}
	return p, nil
}

func portalParams() url.Values {
	v := url.Values{}
	v.Set("client_id", passkeyPortalClient)
	v.Set("backto", "")
	v.Set("customize_id", "")
	v.Set("language", "ja")
	return v
}

// RegisterPasskey はログイン済みのセッションでソフトウェアのパスキーを登録する
func (c *Client) RegisterPasskey() (*PasskeyCredential, error) {
	v := portalParams()
	v.Set("env_info", envInfo())
	init, err := c.getPasskeyAPI(passkeyCreateInitURL, v)
	if err != nil {
		return nil, fmt.Errorf("create_init: %w", err)
	}
	if init.MaxCount != nil && init.MaxCount != false {
		return nil, ErrPasskeyLimit
	}
	if r := init.redirect(); r != "" {
		return nil, fmt.Errorf("create_init がリダイレクトを返した（未ログイン?）: %s", hostPath(r))
	}
	var opts creationOptions
	if err = decodeOptions(init.Data.Options, &opts); err != nil {
		return nil, fmt.Errorf("creation options: %w", err)
	}
	cred, payload, err := newPasskey(opts)
	if err != nil {
		return nil, err
	}
	body, _ := json.Marshal(payload)
	v = portalParams()
	v.Set("credential", string(body))
	v.Set("passkey_id", init.Data.PasskeyID)
	if _, err := c.postPasskeyAPI(passkeyCreateURL, v); err != nil {
		return nil, fmt.Errorf("create: %w", err)
	}
	return cred, nil
}

// LoginWithPasskey はパスワードを使わずパスキーでログインする
func (c *Client) LoginWithPasskey(cred *PasskeyCredential) error {
	params, err := c.startAuthSession()
	if err != nil {
		return err
	}
	v := url.Values{}
	for _, k := range []string{"client_id", "redirect_uri", "customize_id", "prompt", "backto", "response_type", "scope", "state", "nonce"} {
		v.Set(k, params.Get(k))
	}
	v.Set("language", "ja")
	init, err := c.getPasskeyAPI(loginInitURL, v)
	if err != nil {
		return fmt.Errorf("login/init: %w", err)
	}
	var opts requestOptions
	if err = decodeOptions(init.Data.Options, &opts); err != nil {
		return fmt.Errorf("request options: %w", err)
	}
	payload, err := cred.assert(opts)
	if err != nil {
		return err
	}
	body, _ := json.Marshal(payload)
	pv := authParams(params)
	pv.Set("credential", string(body))
	pv.Set("passkey_id", init.Data.PasskeyID)
	pv.Set("env_info", envInfo())
	res, err := c.postPasskeyAPI(loginPasskeyURL, pv)
	if err != nil {
		return fmt.Errorf("login/passkey: %w", err)
	}
	return c.followAuthChain(res.redirect())
}

// DeletePasskey はログイン済みのセッションで指定のパスキーを削除する
func (c *Client) DeletePasskey(credID string) error {
	v := portalParams()
	v.Set("credential_id", credID)
	res, err := c.postPasskeyAPI(passkeyDeleteURL, v)
	if err != nil {
		return err
	}
	if !strings.Contains(res.redirect(), passkeyEnd) {
		return fmt.Errorf("パスキー削除の遷移先が想定外: %s", hostPath(res.redirect()))
	}
	return nil
}

// CredentialID はサーバーの一覧・削除で使う形の ID を返す
func (p *PasskeyCredential) CredentialID() string { return b64url.EncodeToString(p.ID) }

func hostPath(raw string) string {
	u, err := url.Parse(raw)
	if err != nil {
		return "(URL 解析不能)"
	}
	return u.Host + u.Path
}
