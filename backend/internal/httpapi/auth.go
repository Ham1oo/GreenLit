package httpapi

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"time"

	"github.com/ethereum/go-ethereum/accounts"
	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/common/hexutil"
	"github.com/ethereum/go-ethereum/crypto"
	"greenlit/backend/internal/store"
)

const sessionCookie = "greenlit_session"

type authAPI struct {
	db           *store.Store
	origin       *url.URL
	chainID      func(context.Context) (uint64, error)
	chainAllowed func(context.Context, uint64) (bool, error)
}

func ParseOrigin(raw string) (*url.URL, error) {
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" || u.User != nil || raw != u.Scheme+"://"+u.Host {
		return nil, errors.New("APP_ORIGIN must be the public http(s) origin, without a trailing slash")
	}
	return u, nil
}

func randomToken() string {
	var token [32]byte
	rand.Read(token[:])
	return hex.EncodeToString(token[:])
}

func tokenHash(token string) string {
	h := sha256.Sum256([]byte(token))
	return hex.EncodeToString(h[:])
}

func cookieHash(r *http.Request) string {
	c, err := r.Cookie(sessionCookie)
	if err != nil {
		return ""
	}
	return tokenHash(c.Value)
}

func (a authAPI) cookie(w http.ResponseWriter, value string, age int) {
	http.SetCookie(w, &http.Cookie{Name: sessionCookie, Value: value, MaxAge: age, Path: "/api/", HttpOnly: true, SameSite: http.SameSiteStrictMode, Secure: a.origin.Scheme == "https"})
}

func (a authAPI) message(c store.Challenge) string {
	return fmt.Sprintf("%s wants you to sign in with your Ethereum account:\n%s\n\nSign in to GreenLit. This is free and does not authorize a transaction.\n\nURI: %s/\nVersion: 1\nChain ID: %d\nNonce: %s\nIssued At: %s\nExpiration Time: %s", a.origin, c.Address, a.origin, c.ChainID, c.Nonce, time.Unix(c.Issued, 0).UTC().Format(time.RFC3339), time.Unix(c.Expires, 0).UTC().Format(time.RFC3339))
}

func authError(w http.ResponseWriter, err error) {
	if errors.Is(err, sql.ErrNoRows) {
		fail(w, 401, "Войдите с помощью кошелька.")
		return
	}
	log.Print(err)
	fail(w, 500, "Сервер не смог обработать запрос входа.")
}

func authBody(w http.ResponseWriter, r *http.Request, v any) bool {
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
	dec.DisallowUnknownFields()
	if dec.Decode(v) != nil || dec.Decode(&struct{}{}) != io.EOF {
		fail(w, 400, "Неверный формат запроса входа.")
		return false
	}
	return true
}

func (a authAPI) routes(mux *http.ServeMux) {
	register := func(pattern string, handler http.HandlerFunc) {
		mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Cache-Control", "no-store")
			if r.Method == "POST" && r.Header.Get("Origin") != a.origin.String() {
				fail(w, 403, "Адрес сайта отличается от APP_ORIGIN сервера.")
				return
			}
			handler(w, r)
		})
	}
	register("POST /api/auth/nonce", a.nonce)
	register("POST /api/auth/verify", a.verify)
	register("GET /api/auth/session", func(w http.ResponseWriter, r *http.Request) {
		session, err := a.db.Session(r.Context(), cookieHash(r), a.origin.String())
		if err != nil {
			authError(w, err)
			return
		}
		reply(w, 200, session)
	})
	register("POST /api/auth/logout", func(w http.ResponseWriter, r *http.Request) {
		if err := a.db.SignOut(r.Context(), cookieHash(r)); err != nil {
			authError(w, err)
			return
		}
		a.cookie(w, "", -1)
		reply(w, 200, map[string]bool{"ok": true})
	})
}

func (a authAPI) currentChain(w http.ResponseWriter, r *http.Request) (uint64, bool) {
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	id, err := a.chainID(ctx)
	if err != nil {
		log.Print(err)
		fail(w, 503, "Сеть проекта недоступна. Повторите вход позже.")
		return 0, false
	}
	return id, true
}

func (a authAPI) nonce(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Address string
		ChainID uint64
	}
	if !authBody(w, r, &input) {
		return
	}
	if !addressPattern.MatchString(input.Address) {
		fail(w, 400, "Неверный Ethereum-адрес.")
		return
	}
	id := input.ChainID
	if !a.checkChain(w, r, id, 400) {
		return
	}
	now := time.Now()
	c := store.Challenge{Nonce: randomToken(), Address: common.HexToAddress(input.Address).Hex(), ChainID: id, Issued: now.Unix(), Expires: now.Add(5 * time.Minute).Unix()}
	if err := a.db.Issue(r.Context(), c); err != nil {
		authError(w, err)
		return
	}
	reply(w, 200, map[string]string{"nonce": c.Nonce, "message": a.message(c)})
}

func (a authAPI) verify(w http.ResponseWriter, r *http.Request) {
	var input struct{ Nonce, Signature string }
	if !authBody(w, r, &input) {
		return
	}
	c, err := a.db.Challenge(r.Context(), input.Nonce)
	if err != nil {
		authError(w, err)
		return
	}
	id := c.ChainID
	if !a.checkChain(w, r, id, 401) {
		return
	}
	sig, err := hexutil.Decode(input.Signature)
	if err != nil || len(sig) != crypto.SignatureLength || (sig[64] != 27 && sig[64] != 28) {
		fail(w, 401, "Неверная подпись входа.")
		return
	}
	sig[64] -= 27
	pub, err := crypto.SigToPub(accounts.TextHash([]byte(a.message(c))), sig)
	if err != nil || crypto.PubkeyToAddress(*pub).Hex() != c.Address {
		fail(w, 401, "Подпись не соответствует сообщению входа.")
		return
	}
	const lifetime = 24 * time.Hour
	session := store.Session{Address: c.Address, ChainID: id, Expires: time.Now().Add(lifetime).Unix()}
	token := randomToken()
	if err := a.db.SignIn(r.Context(), c.Nonce, cookieHash(r), tokenHash(token), a.origin.String(), session); err != nil {
		authError(w, err)
		return
	}
	a.cookie(w, token, int(lifetime.Seconds()))
	reply(w, 200, session)
}

func (a authAPI) checkChain(w http.ResponseWriter, r *http.Request, id uint64, status int) bool {
	if a.chainAllowed == nil {
		current, ok := a.currentChain(w, r)
		if !ok {
			return false
		}
		if current == id {
			return true
		}
	} else {
		ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
		defer cancel()
		ok, err := a.chainAllowed(ctx, id)
		if err != nil {
			fail(w, 503, "Сеть проекта недоступна. Повторите вход позже.")
			return false
		}
		if ok {
			return true
		}
	}
	fail(w, status, "Выберите поддерживаемую сеть проекта. Повторите вход.")
	return false
}
