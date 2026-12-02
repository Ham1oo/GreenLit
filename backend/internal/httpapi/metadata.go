package httpapi

import (
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"
)

type disclosure struct {
	Mode      string `json:"mode"`
	HumanWork string `json:"humanWork"`
	AITools   string `json:"aiTools"`
}

type metadata struct {
	DraftID    string     `json:"draftId"`
	Title      string     `json:"title"`
	Author     string     `json:"author"`
	Category   string     `json:"category"`
	CoverURL   string     `json:"coverUrl"`
	TrailerURL string     `json:"trailerUrl,omitempty"`
	ReelURL    string     `json:"reelUrl,omitempty"`
	UseOfFunds string     `json:"useOfFunds"`
	Milestones []string   `json:"milestones"`
	Disclosure disclosure `json:"disclosure"`
}

var addressPattern = regexp.MustCompile(`^0x[0-9A-Fa-f]{40}$`)

func validText(s string, max int) bool {
	return strings.TrimSpace(s) != "" && utf8.RuneCountInString(s) <= max
}

func validURL(s string) bool {
	u, err := url.ParseRequestURI(s)
	return err == nil && len(s) <= 2048 && (u.Scheme == "https" || u.Scheme == "http") && u.Hostname() != "" && u.User == nil && !strings.ContainsAny(s, " \t\r\n")
}

func (m metadata) validate() error {
	if !addressPattern.MatchString(m.Author) {
		return errors.New("author must be an Ethereum address")
	}
	if !slices.Contains([]string{"film", "series", "podcast", "game", "music", "other"}, m.Category) {
		return errors.New("invalid category")
	}
	if !slices.Contains([]string{"Human-Made", "AI-Assisted", "AI-Native"}, m.Disclosure.Mode) {
		return errors.New("invalid disclosure.mode")
	}
	for _, field := range []struct {
		name, value string
		max         int
	}{
		{"draftId", m.DraftID, 128}, {"title", m.Title, 160}, {"useOfFunds", m.UseOfFunds, 4000},
		{"disclosure.humanWork", m.Disclosure.HumanWork, 2000}, {"disclosure.aiTools", m.Disclosure.AITools, 2000},
	} {
		if !validText(field.value, field.max) {
			return fmt.Errorf("%s must contain text of at most %d characters", field.name, field.max)
		}
	}
	if !validURL(m.CoverURL) || (m.TrailerURL != "" && !validURL(m.TrailerURL)) || (m.ReelURL != "" && !validURL(m.ReelURL)) {
		return errors.New("media URLs must be absolute HTTP(S) URLs, up to 2048 bytes")
	}
	if len(m.Milestones) < 1 || len(m.Milestones) > 5 {
		return errors.New("provide 1 to 5 milestones")
	}
	for _, name := range m.Milestones {
		if !validText(name, 160) {
			return errors.New("each milestone needs a name of at most 160 characters")
		}
	}
	return nil
}
