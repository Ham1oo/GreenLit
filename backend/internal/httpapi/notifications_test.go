package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"greenlit/backend/internal/chain"
	"greenlit/backend/internal/store"
)

func TestNotificationOwnershipPersistenceAndReorg(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "notifications.sqlite")
	db, err := store.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	origin, _ := ParseOrigin("https://greenlit.example")
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	a := authAPI{db: db, origin: origin}
	mux := http.NewServeMux()
	a.notificationRoutes(mux)
	session := func(address, token string) {
		now := time.Now().Unix()
		must(db.Issue(ctx, store.Challenge{Nonce: token, Address: address, ChainID: 31337, Issued: now, Expires: now + 60}))
		must(db.SignIn(ctx, token, "", tokenHash(token), origin.String(), store.Session{Address: address, ChainID: 31337, Expires: now + 600}))
	}
	session("0xAlice", "alice")
	session("0xBob", "bob")
	item := store.Notification{ID: "notice", Recipient: "0xAlice", Deployment: "dep1", Campaign: "1", Kind: "Refunded", Time: 1, Body: "0 wei", Transaction: "0xtx"}
	must(db.IndexBatch(ctx, "dep1", 7, "hash", []chain.Event{{Name: "Refunded", Transaction: "0xtx", Index: 0, Block: 7, AmountWei: "0"}}))
	must(db.ProjectNotifications(ctx, "dep1", []store.Notification{item}))
	request := func(method, path, token, site, body string, expected int) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest(method, path, bytes.NewBufferString(body))
		r.Header.Set("Origin", site)
		if token != "" {
			r.AddCookie(&http.Cookie{Name: sessionCookie, Value: token})
		}
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		if w.Code != expected {
			t.Fatalf("%s %s: %d %s", method, path, w.Code, w.Body.String())
		}
		return w
	}
	request("GET", "/api/me/notifications", "", origin.String(), "", 401)
	w := request("GET", "/api/me/notifications?wallet=0xAlice", "bob", origin.String(), "", 200)
	var feed struct {
		Items  []store.Notification
		Unread int
	}
	must(json.Unmarshal(w.Body.Bytes(), &feed))
	if len(feed.Items) != 0 {
		t.Fatal("query leaked another account")
	}
	request("POST", "/api/me/notifications/notice/read", "bob", origin.String(), "", 404)
	request("POST", "/api/me/notifications/notice/read", "alice", "https://evil.example", "", 403)
	request("POST", "/api/me/notifications/notice/read", "alice", origin.String(), "", 200)
	must(db.ProjectNotifications(ctx, "dep1", []store.Notification{item, item}))
	rows, count, err := db.Notifications(ctx, "0xALICE")
	must(err)
	if len(rows) != 1 || count != 0 || !rows[0].Read {
		t.Fatal("replay duplicated record or lost read state")
	}
	request("POST", "/api/me/notification-settings", "alice", origin.String(), `{"reminders":false,"wallet":"0xBob"}`, 400)
	request("POST", "/api/me/notification-settings", "alice", origin.String(), `{"reminders":false}`, 200)
	enabled, err := db.Reminders(ctx, "0xBob")
	must(err)
	if !enabled {
		t.Fatal("changed another account settings")
	}
	must(db.Close())
	db, err = store.Open(path)
	must(err)
	defer db.Close()
	rows, count, err = db.Notifications(ctx, "0xAlice")
	must(err)
	if len(rows) != 1 || count != 0 {
		t.Fatal("read state did not survive reopen")
	}
	enabled, err = db.Reminders(ctx, "0xAlice")
	must(err)
	if enabled {
		t.Fatal("settings lost")
	}
	block, hash, err := db.Cursor(ctx, "dep1")
	must(err)
	if block != 7 || hash != "hash" {
		t.Fatal("cursor lost")
	}
	must(db.ResetIndex(ctx, "dep1"))
	rows, _, err = db.Notifications(ctx, "0xAlice")
	must(err)
	if len(rows) != 0 {
		t.Fatal("orphan payment remained confirmed")
	}
	events, err := db.IndexedEvents(ctx, "dep1")
	must(err)
	if len(events) != 0 {
		t.Fatal("orphan events retained")
	}
	// Canonical replay retains read state if the same transaction returns.
	must(db.ProjectNotifications(ctx, "dep1", []store.Notification{item}))
	rows, count, err = db.Notifications(ctx, "0xAlice")
	must(err)
	if len(rows) != 1 || count != 0 {
		t.Fatal("canonical replay lost read state")
	}
	item.ID = "other-deploy"
	item.Deployment = "dep2"
	must(db.ProjectNotifications(ctx, "dep2", []store.Notification{item}))
	rows, _, err = db.Notifications(ctx, "0xAlice")
	must(err)
	if len(rows) != 2 {
		t.Fatal("deployment identities mixed")
	}
}
