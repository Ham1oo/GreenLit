package httpapi

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/ethereum/go-ethereum/accounts"
	"github.com/ethereum/go-ethereum/common/hexutil"
	"github.com/ethereum/go-ethereum/crypto"
	"greenlit/backend/internal/chain"
	"greenlit/backend/internal/store"
)

func TestWalletSession(t *testing.T) {
	path := filepath.Join(t.TempDir(), "auth.db")
	db, err := store.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	origin, err := ParseOrigin("https://greenlit.example")
	if err != nil {
		t.Fatal(err)
	}
	chainID := uint64(31337)
	a := authAPI{db: db, origin: origin, chainID: func(context.Context) (uint64, error) { return chainID, nil }}
	mux := http.NewServeMux()
	a.routes(mux)
	addCampaignRoutes(mux, db, chain.Source{}, origin.String())
	key, err := crypto.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	address := crypto.PubkeyToAddress(key.PublicKey).Hex()

	request := func(method, path, site string, body []byte, cookie *http.Cookie) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, path, bytes.NewReader(body))
		r.Header.Set("Origin", site)
		if cookie != nil {
			r.AddCookie(cookie)
		}
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		return w
	}
	want := func(w *httptest.ResponseRecorder, status int) {
		t.Helper()
		if w.Code != status {
			t.Fatalf("got %d, want %d (%s)", w.Code, status, w.Body.String())
		}
	}
	input, _ := json.Marshal(map[string]any{"address": address, "chainId": chainID})
	want(request("POST", "/api/auth/nonce", "https://other.example", input, nil), 403)
	challenge := func() store.Challenge {
		t.Helper()
		w := request("POST", "/api/auth/nonce", origin.String(), input, nil)
		want(w, 200)
		var result struct{ Nonce, Message string }
		if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil {
			t.Fatal(err)
		}
		c, err := db.Challenge(context.Background(), result.Nonce)
		if err != nil || c.Expires-c.Issued != 300 || c.Address != address || a.message(c) != result.Message {
			t.Fatal("inconsistent challenge", err)
		}
		return c
	}
	signed := func(c store.Challenge, msg string) []byte {
		t.Helper()
		sig, err := crypto.Sign(accounts.TextHash([]byte(msg)), key)
		if err != nil {
			t.Fatal(err)
		}
		sig[64] += 27
		body, _ := json.Marshal(map[string]string{"nonce": c.Nonce, "signature": hexutil.Encode(sig)})
		return body
	}
	verify := func(body []byte) *httptest.ResponseRecorder {
		return request("POST", "/api/auth/verify", origin.String(), body, nil)
	}

	c := challenge()
	msg := a.message(c)
	for _, replacement := range [][2]string{
		{"greenlit.example wants", "other.example wants"},
		{"URI: https://greenlit.example/", "URI: https://greenlit.example/other"},
		{address, "0x0000000000000000000000000000000000000001"},
		{"31337", "1"}, {c.Nonce, randomToken()}, {"Issued At: 2", "Issued At: 3"},
	} {
		want(verify(signed(c, strings.Replace(msg, replacement[0], replacement[1], 1))), 401)
	}
	body := signed(c, msg)
	chainID = 1
	want(verify(body), 401)
	want(request("POST", "/api/auth/nonce", origin.String(), input, nil), 400)
	chainID = 31337
	results := make(chan *httptest.ResponseRecorder, 2)
	for range 2 {
		go func() { results <- verify(body) }()
	}
	var codes []int
	var cookie *http.Cookie
	for range 2 {
		w := <-results
		codes = append(codes, w.Code)
		if w.Code == 200 {
			cookie = w.Result().Cookies()[0]
		}
	}
	slices.Sort(codes)
	if !slices.Equal(codes, []int{200, 401}) {
		t.Fatal("concurrent verify", codes)
	}
	if !cookie.HttpOnly || !cookie.Secure || cookie.SameSite != http.SameSiteStrictMode || cookie.MaxAge != 86400 {
		t.Fatal("cookie attributes")
	}
	w := request("GET", "/api/auth/session", "", nil, cookie)
	want(w, 200)
	var session store.Session
	if err := json.Unmarshal(w.Body.Bytes(), &session); err != nil || session.Address != address || session.ChainID != chainID {
		t.Fatal("session identity", err)
	}
	want(request("POST", "/api/auth/logout", origin.String(), nil, cookie), 200)
	want(request("GET", "/api/me/support?backer="+address, "", nil, cookie), 401)
	want(request("GET", "/api/auth/session", "", nil, cookie), 401)

	// Move persisted deadlines to the boundary without a wall-clock sleep.
	raw, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer raw.Close()
	c = challenge()
	if _, err := raw.Exec("UPDATE login_challenges SET expires=unixepoch() WHERE nonce=?", c.Nonce); err != nil {
		t.Fatal(err)
	}
	want(verify(signed(c, a.message(c))), 401)
	c = challenge()
	w = verify(signed(c, a.message(c)))
	want(w, 200)
	cookie = w.Result().Cookies()[0]
	if _, err := raw.Exec("UPDATE sessions SET expires=? WHERE token_hash=?", time.Now().Unix(), tokenHash(cookie.Value)); err != nil {
		t.Fatal(err)
	}
	want(request("GET", "/api/me/support", "", nil, cookie), 401)
}
