package scraper

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"
)

func testCreationOptions() creationOptions {
	var o creationOptions
	o.Challenge = "Y2hhbGxlbmdl"
	o.RP.ID = "account.bandainamcoid.com"
	o.User.ID = b64url.EncodeToString([]byte("user-1"))
	o.PubKeyCredParams = []struct {
		Alg int `json:"alg"`
	}{{Alg: -257}, {Alg: -7}}
	return o
}

func TestNewPasskeyAttestation(t *testing.T) {
	cred, payload, err := newPasskey(testCreationOptions())
	if err != nil {
		t.Fatal(err)
	}
	resp := payload["response"].(map[string]any)
	ad, _ := b64url.DecodeString(resp["authenticatorData"].(string))

	rpHash := sha256.Sum256([]byte("account.bandainamcoid.com"))
	if !bytes.Equal(ad[:32], rpHash[:]) {
		t.Error("rpIdHash が一致しない")
	}
	if ad[32] != flagUP|flagUV|flagAT {
		t.Errorf("flags = %#x", ad[32])
	}
	idLen := int(ad[53])<<8 | int(ad[54])
	if idLen != 32 || !bytes.Equal(ad[55:55+idLen], cred.ID) {
		t.Error("credential id が authData に入っていない")
	}
	// COSE 鍵の X 座標が公開鍵と一致する
	k, _ := x509.ParsePKCS8PrivateKey(cred.PrivateKey)
	raw, _ := k.(*ecdsa.PrivateKey).PublicKey.Bytes()
	if !bytes.Contains(ad[55+idLen:], raw[1:33]) || !bytes.Contains(ad[55+idLen:], raw[33:]) {
		t.Error("COSE 鍵に公開鍵の座標が無い")
	}
	att, _ := b64url.DecodeString(resp["attestationObject"].(string))
	if !bytes.HasPrefix(att, append([]byte{0xa3, 0x63}, "fmt"...)) || !bytes.HasSuffix(att, ad) {
		t.Error("attestationObject の形が違う")
	}
	var cd map[string]any
	b, _ := b64url.DecodeString(resp["clientDataJSON"].(string))
	_ = json.Unmarshal(b, &cd)
	if cd["type"] != "webauthn.create" || cd["origin"] != passkeyOrigin || cd["challenge"] != "Y2hhbGxlbmdl" {
		t.Errorf("clientDataJSON = %v", cd)
	}
	if string(cred.UserHandle) != "user-1" {
		t.Errorf("userHandle = %q", cred.UserHandle)
	}
}

func TestNewPasskeyRequiresES256(t *testing.T) {
	o := testCreationOptions()
	o.PubKeyCredParams = o.PubKeyCredParams[:1]
	if _, _, err := newPasskey(o); err == nil {
		t.Fatal("ES256 が無いのに成功した")
	}
}

func TestAssertSignatureVerifies(t *testing.T) {
	cred, _, err := newPasskey(testCreationOptions())
	if err != nil {
		t.Fatal(err)
	}
	payload, err := cred.assert(requestOptions{Challenge: "abc", RPID: "account.bandainamcoid.com"})
	if err != nil {
		t.Fatal(err)
	}
	resp := payload["response"].(map[string]any)
	ad, _ := b64url.DecodeString(resp["authenticatorData"].(string))
	cd, _ := b64url.DecodeString(resp["clientDataJSON"].(string))
	sig, _ := b64url.DecodeString(resp["signature"].(string))

	k, _ := x509.ParsePKCS8PrivateKey(cred.PrivateKey)
	h := sha256.Sum256(cd)
	digest := sha256.Sum256(append(append([]byte{}, ad...), h[:]...))
	if !ecdsa.VerifyASN1(&k.(*ecdsa.PrivateKey).PublicKey, digest[:], sig) {
		t.Fatal("署名が検証できない")
	}
	if ad[32] != flagUP|flagUV || len(ad) != 37 {
		t.Errorf("assertion の authData が不正: flags=%#x len=%d", ad[32], len(ad))
	}
	if _, err := cred.assert(requestOptions{Challenge: "abc", RPID: "evil.example"}); err == nil {
		t.Error("rpId 違いを拒否しない")
	}
}

func TestDecodeOptions(t *testing.T) {
	var o requestOptions
	// サーバーは options を JSON 文字列で返す
	raw := json.RawMessage(`"{\"challenge\":\"c\",\"rpId\":\"r\"}"`)
	if err := decodeOptions(raw, &o); err != nil || o.Challenge != "c" || o.RPID != "r" {
		t.Fatalf("o=%+v err=%v", o, err)
	}
	if err := decodeOptions(json.RawMessage(`null`), &o); err == nil {
		t.Error("null を受け入れた")
	}
}

type rtFunc func(*http.Request) (*http.Response, error)

func (f rtFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func jsonResp(r *http.Request, body string) *http.Response {
	return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(body)), Request: r}
}

func testClient(rt http.RoundTripper) *Client {
	c := NewClient("", "")
	c.HTTPClient.Transport = rt
	return c
}

// create_init の max_count が JS の真偽で真なら ErrPasskeyLimit で、create を POST しない
func TestRegisterPasskeyLimit(t *testing.T) {
	for _, mc := range []string{"true", "1", `"5"`} {
		var paths []string
		c := testClient(rtFunc(func(r *http.Request) (*http.Response, error) {
			paths = append(paths, r.URL.Path)
			return jsonResp(r, `{"result":"OK","max_count":`+mc+`,"data":{}}`), nil
		}))
		if _, err := c.RegisterPasskey(); !errors.Is(err, ErrPasskeyLimit) {
			t.Fatalf("max_count=%s err = %v", mc, err)
		}
		for _, p := range paths {
			if strings.HasSuffix(p, "/passkey/create") {
				t.Error("上限なのに create を呼んだ")
			}
		}
	}
	for _, mc := range []string{"false", "0", `""`, "null"} {
		c := testClient(rtFunc(func(r *http.Request) (*http.Response, error) {
			return jsonResp(r, `{"result":"OK","max_count":`+mc+`,"data":{}}`), nil
		}))
		if _, err := c.RegisterPasskey(); errors.Is(err, ErrPasskeyLimit) {
			t.Errorf("max_count=%s を上限と判定した", mc)
		}
	}
}

// 削除は redirect が passkeyEnd のときだけ成功
func TestDeletePasskeyRequiresEndRedirect(t *testing.T) {
	del := func(redirect string) error {
		c := testClient(rtFunc(func(r *http.Request) (*http.Response, error) {
			return jsonResp(r, `{"result":"OK","redirect":"`+redirect+`"}`), nil
		}))
		return c.DeletePasskey("id")
	}
	if err := del("https://account.bandainamcoid.com/passkeyEnd.html"); err != nil {
		t.Errorf("passkeyEnd なのに失敗: %v", err)
	}
	if err := del("https://account.bandainamcoid.com/login.html"); err == nil {
		t.Error("login への遷移を成功とみなした")
	}
}

func statusResp(r *http.Request, code int, body string) *http.Response {
	resp := jsonResp(r, body)
	resp.StatusCode = code
	return resp
}

// JSON でない応答は status で分類し、拒否(ErrLoginFailed)にはしない
func TestPasskeyAPIClassifiesNonJSON(t *testing.T) {
	cases := []struct {
		code int
		want error
	}{{503, ErrServerError}, {403, ErrAccessDenied}, {429, ErrAccessDenied}, {404, ErrHTTPRequestFailed}, {200, ErrHTTPRequestFailed}}
	for _, tc := range cases {
		c := testClient(rtFunc(func(r *http.Request) (*http.Response, error) {
			return statusResp(r, tc.code, "<html>busy</html>"), nil
		}))
		_, err := c.RegisterPasskey()
		if !errors.Is(err, tc.want) || errors.Is(err, ErrLoginFailed) || IsSessionExpired(err) {
			t.Errorf("status=%d err=%v", tc.code, err)
		}
	}
}

type errReader struct{}

func (errReader) Read([]byte) (int, error) { return 0, io.ErrUnexpectedEOF }

func TestPasskeyAPIBodyReadFailureIsTransient(t *testing.T) {
	c := testClient(rtFunc(func(r *http.Request) (*http.Response, error) {
		resp := jsonResp(r, "")
		resp.Body = io.NopCloser(errReader{})
		return resp, nil
	}))
	_, err := c.RegisterPasskey()
	if !errors.Is(err, ErrHTTPRequestFailed) || errors.Is(err, ErrLoginFailed) {
		t.Errorf("err = %v", err)
	}
}
