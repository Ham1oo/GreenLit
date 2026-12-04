package httpapi

import (
	"database/sql"
	"errors"
	"greenlit/backend/internal/store"
	"net/http"
	"strings"
)

func (a authAPI) notificationRoutes(mux *http.ServeMux) {
	handle := func(pattern string, fn func(http.ResponseWriter, *http.Request, store.Session)) {
		mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Cache-Control", "no-store")
			if r.Method == "POST" && r.Header.Get("Origin") != a.origin.String() {
				fail(w, 403, "Адрес сайта отличается от APP_ORIGIN сервера.")
				return
			}
			session, err := a.db.Session(r.Context(), cookieHash(r), a.origin.String())
			if err != nil {
				authError(w, err)
				return
			}
			if expected := r.Header.Get("X-GreenLit-Account"); expected != "" && !strings.EqualFold(expected, session.Address) {
				fail(w, 401, "Аккаунт изменился. Повторите вход.")
				return
			}
			fn(w, r, session)
		})
	}
	handle("GET /api/me/notifications", func(w http.ResponseWriter, r *http.Request, s store.Session) {
		items, unread, err := a.db.Notifications(r.Context(), s.Address)
		if err != nil {
			fail(w, 500, "Не удалось загрузить уведомления.")
			return
		}
		enabled, err := a.db.Reminders(r.Context(), s.Address)
		if err != nil {
			fail(w, 500, "Не удалось загрузить настройки.")
			return
		}
		clock, err := a.db.NotificationClock(r.Context())
		if err != nil {
			fail(w, 500, "Не удалось прочитать часы уведомлений.")
			return
		}
		reply(w, 200, map[string]any{"items": items, "unread": unread, "reminders": enabled, "clockTime": clock})
	})
	read := func(w http.ResponseWriter, r *http.Request, s store.Session) {
		err := a.db.ReadNotification(r.Context(), s.Address, r.PathValue("id"))
		if errors.Is(err, sql.ErrNoRows) {
			fail(w, 404, "Уведомление не найдено.")
			return
		}
		if err != nil {
			fail(w, 500, "Не удалось сохранить прочитанность.")
			return
		}
		reply(w, 200, map[string]bool{"ok": true})
	}
	handle("POST /api/me/notifications/read-all", read)
	handle("POST /api/me/notifications/{id}/read", read)
	handle("POST /api/me/notification-settings", func(w http.ResponseWriter, r *http.Request, s store.Session) {
		var body struct {
			Reminders *bool `json:"reminders"`
		}
		if !authBody(w, r, &body) {
			return
		}
		if body.Reminders == nil {
			fail(w, 400, "Укажите reminders.")
			return
		}
		if err := a.db.SetReminders(r.Context(), s.Address, *body.Reminders); err != nil {
			fail(w, 500, "Не удалось сохранить настройки.")
			return
		}
		reply(w, 200, map[string]bool{"ok": true})
	})
}
