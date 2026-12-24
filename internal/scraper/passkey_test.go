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
	"net/url"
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

// 認証 API(account-api)をパスで振り分ける偽の通信路。呼び出しを記録する
type bandaiSite struct {
	t      *testing.T
	routes map[string]func(r *http.Request, form url.Values) string
	calls  []string
	forms  map[string]url.Values
}

func newBandaiSite(t *testing.T) *bandaiSite {
	return &bandaiSite{t: t, routes: map[string]func(*http.Request, url.Values) string{}, forms: map[string]url.Values{}}
}

func (s *bandaiSite) RoundTrip(r *http.Request) (*http.Response, error) {
	form := r.URL.Query()
	if r.Method == http.MethodPost {
		body, _ := io.ReadAll(r.Body)
		form, _ = url.ParseQuery(string(body))
	}
	key := r.URL.Host + r.URL.Path
	s.calls = append(s.calls, key)
	s.forms[key] = form
	h, ok := s.routes[key]
	if !ok {
		s.t.Fatalf("想定外のリクエスト: %s %s", r.Method, key)
	}
	return jsonResp(r, h(r, form)), nil
}

func jsonString(t *testing.T, v any) string {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

// jar に入っている Cookie が、API に送る cookie 項目に載る
func cookieField(t *testing.T, form url.Values) map[string]string {
	t.Helper()
	var m map[string]string
	if err := json.Unmarshal([]byte(form.Get("cookie")), &m); err != nil {
		t.Fatalf("cookie 項目が JSON でない: %q", form.Get("cookie"))
	}
	return m
}

// 登録の通し(create_init → create)。保存する鍵と POST した credential が一致し、jar の Cookie が両方に載る
func TestRegisterPasskeyFlow(t *testing.T) {
	site := newBandaiSite(t)
	opts := testCreationOptions()
	site.routes["account-api.bandainamcoid.com/v3/passkey/create_init"] = func(*http.Request, url.Values) string {
		return `{"result":"OK","data":{"passkey_id":"pk-1","options":` + jsonString(t, jsonString(t, opts)) + `}}`
	}
	site.routes["account-api.bandainamcoid.com/v3/passkey/create"] = func(*http.Request, url.Values) string {
		return `{"result":"OK"}`
	}
	c := testClient(site)
	base, _ := url.Parse("https://account.bandainamcoid.com/")
	c.HTTPClient.Jar.SetCookies(base, []*http.Cookie{{Name: "SSO", Value: "sso-token", Path: "/"}})

	cred, err := c.RegisterPasskey()
	if err != nil {
		t.Fatal(err)
	}
	if strings.Join(site.calls, ",") != "account-api.bandainamcoid.com/v3/passkey/create_init,account-api.bandainamcoid.com/v3/passkey/create" {
		t.Fatalf("呼び出し順 = %v", site.calls)
	}
	init := site.forms["account-api.bandainamcoid.com/v3/passkey/create_init"]
	if init.Get("client_id") != passkeyPortalClient || init.Get("env_info") != `{"mobile":false,"platform":"catalyzer"}` {
		t.Errorf("create_init のパラメータ = %v", init)
	}
	if cookieField(t, init)["SSO"] != "sso-token" {
		t.Errorf("create_init に jar の Cookie が載っていない: %v", init.Get("cookie"))
	}
	form := site.forms["account-api.bandainamcoid.com/v3/passkey/create"]
	if form.Get("passkey_id") != "pk-1" || form.Get("client_id") != passkeyPortalClient || cookieField(t, form)["SSO"] != "sso-token" {
		t.Errorf("create のフォーム = %v", form)
	}
	var posted struct {
		ID, Type string
	}
	_ = json.Unmarshal([]byte(form.Get("credential")), &posted)
	if posted.ID != cred.CredentialID() || posted.Type != "public-key" {
		t.Errorf("POST した credential(%+v)と保存する鍵(%s)が違う", posted, cred.CredentialID())
	}
}

// 再ログインの通し(login/init → login/passkey → 認証の遷移)。本文の Cookie が jar に入り、次の段に引き継がれる
func TestLoginWithPasskeyFlow(t *testing.T) {
	cred, _, err := newPasskey(testCreationOptions())
	if err != nil {
		t.Fatal(err)
	}
	const api = "account-api.bandainamcoid.com/v3/"
	site := newBandaiSite(t)
	site.routes["web.vsmobile.jp/exvs2ib/login"] = func(*http.Request, url.Values) string { return "<html></html>" }
	site.routes["www.bandainamcoid.com/v2/oauth2/auth"] = func(*http.Request, url.Values) string { return "" }
	site.routes[api+"login/init"] = func(*http.Request, url.Values) string {
		return `{"result":"OK","data":{"passkey_id":"pk-2","options":` + jsonString(t, `{"challenge":"chal","rpId":"account.bandainamcoid.com"}`) + `}}`
	}
	site.routes[api+"login/passkey"] = func(*http.Request, url.Values) string {
		return `{"result":"OK","redirect":"https://account.bandainamcoid.com/login.html?client_id=gundamexvs&redirect_uri=ru&backto=bt&customize_id=cid",` +
			`"cookie":{"sso":{"name":"SSO","value":"fresh","domain":".bandainamcoid.com","path":"/"}}}`
	}
	site.routes["account.bandainamcoid.com/login.html"] = func(*http.Request, url.Values) string { return "" }
	site.routes[api+"login/agree"] = func(*http.Request, url.Values) string {
		return `{"result":"OK","redirect":"https://web.vsmobile.jp/exvs2ib/regist"}`
	}
	site.routes["web.vsmobile.jp/exvs2ib/regist"] = func(*http.Request, url.Values) string { return "" }

	// OAuth 入口はログイン画面へ遷移した体で、着地 URL にパラメータを載せる
	landing := "https://account.bandainamcoid.com/login.html?client_id=gundamexvs&redirect_uri=ru&customize_id=c&prompt=p&backto=b&response_type=code&scope=s&state=st&nonce=n"
	rt := rtFunc(func(r *http.Request) (*http.Response, error) {
		resp, err := site.RoundTrip(r)
		if err == nil && r.URL.Host == "www.bandainamcoid.com" {
			lr, _ := http.NewRequest(http.MethodGet, landing, nil)
			resp.Request = lr
		}
		return resp, err
	})
	c := testClient(rt)

	if err := c.LoginWithPasskey(cred); err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(site.calls, ","); !strings.Contains(got, api+"login/init,"+api+"login/passkey,account.bandainamcoid.com/login.html,"+api+"login/agree,web.vsmobile.jp/exvs2ib/regist") {
		t.Fatalf("呼び出し順 = %v", site.calls)
	}
	init := site.forms[api+"login/init"]
	for k, want := range map[string]string{"client_id": "gundamexvs", "state": "st", "nonce": "n", "scope": "s", "language": "ja"} {
		if init.Get(k) != want {
			t.Errorf("login/init の %s = %q, want %q", k, init.Get(k), want)
		}
	}
	pf := site.forms[api+"login/passkey"]
	if pf.Get("passkey_id") != "pk-2" || pf.Get("env_info") != envInfo() || pf.Get("client_id") != "gundamexvs" {
		t.Errorf("login/passkey のフォーム = %v", pf)
	}
	var posted struct {
		ID       string
		Response struct{ Signature string }
	}
	_ = json.Unmarshal([]byte(pf.Get("credential")), &posted)
	if posted.ID != cred.CredentialID() || posted.Response.Signature == "" {
		t.Errorf("assertion = %+v", posted)
	}
	if _, has := cookieField(t, pf)["SSO"]; has {
		t.Error("login/passkey の時点では本文の Cookie はまだ無いはず")
	}
	// login/passkey の本文の Cookie が jar に入り、次の agree に引き継がれる
	if got := cookieField(t, site.forms[api+"login/agree"])["SSO"]; got != "fresh" {
		t.Errorf("agree の cookie 項目 SSO = %q", got)
	}
	base, _ := url.Parse("https://account.bandainamcoid.com/")
	var final string
	for _, ck := range c.HTTPClient.Jar.Cookies(base) {
		if ck.Name == "SSO" {
			final = ck.Value
		}
	}
	if final != "fresh" {
		t.Errorf("最終的な jar の SSO = %q", final)
	}
}
