package httpapi

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"greenlit/backend/internal/chain"
	"greenlit/backend/internal/store"
)

func TestDraftRoundTrip(t *testing.T) {
	path := filepath.Join(t.TempDir(), "test.sqlite")
	db, err := store.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	origin, _ := ParseOrigin("http://127.0.0.1:5173")
	h := Handler(db, chain.Source{}, origin)
	request := func(method, path string, body []byte, status int) []byte {
		t.Helper()
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest(method, path, bytes.NewReader(body)))
		if w.Code != status {
			t.Fatalf("%s %s: got %d, want %d: %s", method, path, w.Code, status, w.Body)
		}
		return w.Body.Bytes()
	}

	fixture, err := os.ReadFile("../../testdata/film.json")
	if err != nil {
		t.Fatal(err)
	}
	post := func(body []byte) map[string]string {
		t.Helper()
		result := request("POST", "/api/metadata", body, 200)
		var hashes map[string]string
		if err := json.Unmarshal(result, &hashes); err != nil {
			t.Fatal(err)
		}
		return hashes
	}
	first := post(fixture)
	// Independent ethers v6 vectors for the persisted UTF-8 bytes.
	for kind, expected := range map[string]string{
		"metadata":    "0x98329a43641979b07c5a3edeba3cc5f0caa96da3536e03c6ed15d02673bb061b",
		"disclosures": "0x75762dd2adbf11217ad84eac18015e53e8dde20824be060a40baeec2bbcba383",
	} {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest("GET", "/api/"+kind+"/"+expected, nil))
		if kind == "metadata" && w.Header().Get("X-Disclosure-Hash") != first["disclosureHash"] {
			t.Fatal("verified metadata must point to the exact saved disclosure")
		}
		body := w.Body.Bytes()
		if hash(body) != expected {
			t.Fatalf("%s: returned bytes do not match key", kind)
		}
	}
	// Serialize the keys in sorted order with compact formatting.
	var fields map[string]any
	if err := json.Unmarshal(fixture, &fields); err != nil {
		t.Fatal(err)
	}
	reordered, err := json.Marshal(fields)
	if err != nil {
		t.Fatal(err)
	}
	second := post(reordered)
	if second["metadataHash"] != first["metadataHash"] || second["disclosureHash"] != first["disclosureHash"] {
		t.Fatal("formatting changed the keys")
	}
	inspect, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer inspect.Close()
	var count int
	if err := inspect.QueryRow("SELECT COUNT(*) FROM documents").Scan(&count); err != nil || count != 2 {
		t.Fatalf("want two distinct documents, got %d (%v)", count, err)
	}
	changed := post(bytes.Replace(fixture, []byte("сеанс"), []byte("сеанс!"), 1))
	if changed["metadataHash"] == first["metadataHash"] || changed["disclosureHash"] != first["disclosureHash"] {
		t.Fatal("title change must affect only the metadata hash")
	}
	for _, change := range [][2]string{
		{"Фильм «Последний сеанс»", " "}, {"https://example.org/cover.jpg", "/cover.jpg"},
		{"film", "invalid"}, {"Human-Made", "unknown"},
	} {
		request("POST", "/api/metadata", bytes.Replace(fixture, []byte(change[0]), []byte(change[1]), 1), 400)
	}
	request("GET", "/api/metadata/"+first["disclosureHash"], nil, 404)
	request("GET", "/api/disclosures/"+first["metadataHash"], nil, 404)
}
