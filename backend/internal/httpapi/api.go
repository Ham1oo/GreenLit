package httpapi

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"unicode/utf8"

	"golang.org/x/crypto/sha3"
	"greenlit/backend/internal/chain"
	"greenlit/backend/internal/store"
)

func hash(body []byte) string {
	h := sha3.NewLegacyKeccak256()
	h.Write(body)
	return "0x" + hex.EncodeToString(h.Sum(nil))
}

func reply(w http.ResponseWriter, code int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	json.NewEncoder(w).Encode(value)
}

func fail(w http.ResponseWriter, code int, message string) {
	reply(w, code, map[string]string{"error": message})
}

func Handler(db *store.Store, source chain.Source, origin *url.URL) http.Handler {
	mux := http.NewServeMux()
	auth := authAPI{db: db, origin: origin, chainID: func(ctx context.Context) (uint64, error) {
		s, err := source.Open(ctx)
		if err != nil {
			return 0, err
		}
		defer s.Close()
		return s.Deployment.ChainID, nil
	}}
	auth.chainAllowed = func(ctx context.Context, id uint64) (bool, error) {
		sources, err := source.Sources()
		if err != nil {
			return false, err
		}
		var lastErr error
		for _, src := range sources {
			s, err := src.Open(ctx)
			if err != nil {
				lastErr = err
				continue
			}
			match := s.Deployment.ChainID == id
			s.Close()
			if match {
				return true, nil
			}
		}
		return false, lastErr
	}
	auth.routes(mux)
	auth.notificationRoutes(mux)
	addCampaignRoutes(mux, db, source, origin.String())
	mux.HandleFunc("GET /api/health", func(w http.ResponseWriter, r *http.Request) {
		reply(w, http.StatusOK, map[string]string{"status": "ok"})
	})
	mux.HandleFunc("POST /api/metadata", func(w http.ResponseWriter, r *http.Request) {
		data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 64<<10))
		if err != nil {
			var tooLarge *http.MaxBytesError
			if errors.As(err, &tooLarge) {
				fail(w, 413, "body exceeds 64 KiB")
			} else {
				fail(w, 400, "cannot read body")
			}
			return
		}
		if !utf8.Valid(data) || !json.Valid(data) {
			fail(w, 400, "expected one UTF-8 JSON document")
			return
		}
		var m metadata
		dec := json.NewDecoder(bytes.NewReader(data))
		dec.DisallowUnknownFields()
		if err := dec.Decode(&m); err != nil {
			fail(w, 400, err.Error())
			return
		}
		if err := m.validate(); err != nil {
			fail(w, 400, err.Error())
			return
		}
		m.Author = strings.ToLower(m.Author)
		// Both structures contain only JSON strings, slices and fixed fields.
		meta, _ := json.Marshal(m)
		disc, _ := json.Marshal(m.Disclosure)
		mh, dh := hash(meta), hash(disc)
		if err := db.Save(r.Context(), mh, meta, dh, disc); err != nil {
			log.Print(err)
			fail(w, 500, "cannot save documents")
			return
		}
		reply(w, 200, map[string]string{"metadataHash": mh, "disclosureHash": dh})
	})
	for _, kind := range []string{"metadata", "disclosures"} {
		mux.HandleFunc("GET /api/"+kind+"/{hash}", func(w http.ResponseWriter, r *http.Request) {
			key := strings.ToLower(r.PathValue("hash"))
			if !hashPattern.MatchString(key) {
				fail(w, 400, "expected a 32-byte hex hash with 0x prefix")
				return
			}
			body, err := db.Read(r.Context(), kind, key)
			if errors.Is(err, sql.ErrNoRows) {
				fail(w, 404, "document not found")
				return
			}
			if err != nil {
				log.Print(err)
				fail(w, 500, "cannot read document")
				return
			}
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
			if kind == "metadata" {
				var m struct {
					Disclosure json.RawMessage `json:"disclosure"`
				}
				if json.Unmarshal(body, &m) == nil {
					w.Header().Set("X-Disclosure-Hash", hash(m.Disclosure))
				}
			}
			w.Write(body)
		})
	}
	return mux
}

var hashPattern = regexp.MustCompile(`^0x[0-9a-f]{64}$`)
