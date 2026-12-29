package control

import (
	"cmp"
	"encoding/json"
	"net/http"
	"slices"
	"strings"

	bolt "go.etcd.io/bbolt"
)

const (
	adminKeywordsPath     = v2 + "/admin/keywords"
	adminKeywordStatsPath = v2 + "/admin/keyword-stats"
	keywordPrefix         = "keyword/"
	keywordLimit          = 5000
)

type keyword struct {
	ID        string `json:"id"`
	Kind      string `json:"kind"`
	UserID    string `json:"userId"`
	Platform  string `json:"platform"`
	Text      string `json:"text"`
	Note      string `json:"note"`
	Enabled   bool   `json:"enabled"`
	Revision  int    `json:"revision"`
	UpdatedAt int64  `json:"updatedAt"`
}

type keywordRow struct {
	keyword
	Username string `json:"username"`
}

type keywordAdd struct {
	Kind     string   `json:"kind"`
	UserID   string   `json:"userId"`
	Platform string   `json:"platform"`
	Texts    []string `json:"texts"`
	Note     string   `json:"note"`
	Reason   string   `json:"reason"`
}

type keywordEdit struct {
	Revision int     `json:"revision"`
	Enabled  *bool   `json:"enabled"`
	Note     *string `json:"note"`
	Reason   string  `json:"reason"`
}

type keywordAddResult struct {
	Added   int `json:"added"`
	Skipped int `json:"skipped"`
}

func normalizeKeyword(text string) string {
	return strings.Join(strings.Fields(strings.ToLower(text)), " ")
}

func validKeywordReason(reason string) bool {
	return strings.TrimSpace(reason) != "" && validAccountText(reason, 160)
}

func keywordAuditReason(reason string, rows []keyword) string {
	normalized := normalizeKeyword(reason)
	for _, row := range rows {
		if strings.Contains(normalized, normalizeKeyword(row.Text)) {
			return "[已隐去]"
		}
	}
	return strings.TrimSpace(reason)
}

func (s *Server) adminKeywords(w http.ResponseWriter, r *http.Request, actor string) {
	var op transaction
	switch r.Method {
	case http.MethodGet:
		if !readRequest(w, r, nil) {
			return
		}
		op = listKeywords
	case http.MethodPost:
		var in keywordAdd
		if !readLimited(w, r, &in, 64<<10) {
			return
		}
		op = func(b *bolt.Bucket, now int64) (any, error) { return addKeywords(b, now, actor, in) }
	case http.MethodPut:
		var in keywordEdit
		if !readRequest(w, r, &in) {
			return
		}
		id := r.PathValue("id")
		op = func(b *bolt.Bucket, now int64) (any, error) { return editKeyword(b, now, actor, id, in) }
	}
	value, err := s.update(op)
	respond(w, value, err)
}

func listKeywords(b *bolt.Bucket, _ int64) (any, error) {
	rows, err := list[keyword](b, keywordPrefix)
	if err != nil {
		return nil, err
	}
	users, err := list[account](b, "user/")
	if err != nil {
		return nil, err
	}
	names := make(map[string]string, len(users))
	for _, user := range users {
		names[user.ID] = user.Name
	}
	result := make([]keywordRow, 0, len(rows))
	for _, row := range rows {
		result = append(result, keywordRow{row, names[row.UserID]})
	}
	return map[string]any{"keywords": result}, nil
}

func addKeywords(b *bolt.Bucket, now int64, actor string, in keywordAdd) (any, error) {
	if (in.Kind != "search" && in.Kind != "stop" && in.Kind != "forbidden") ||
		(in.Platform != "" && in.Platform != "douyin" && in.Platform != "kuaishou" && in.Platform != "xhs") ||
		len(in.Texts) < 1 || len(in.Texts) > 100 || !validAccountText(in.Note, 80) || !validKeywordReason(in.Reason) {
		return nil, bad
	}
	if in.UserID != "" {
		if !validID(in.UserID) || b.Get([]byte("user/"+in.UserID)) == nil {
			return nil, missing
		}
	}
	rows, err := list[keyword](b, keywordPrefix)
	if err != nil {
		return nil, err
	}
	seen := make(map[string]bool)
	for _, row := range rows {
		if row.Kind == in.Kind && row.UserID == in.UserID && row.Platform == in.Platform {
			seen[normalizeKeyword(row.Text)] = true
		}
	}
	var added []keyword
	for _, text := range in.Texts {
		normalized := normalizeKeyword(text)
		if normalized == "" || !validAccountText(text, 40) {
			return nil, bad
		}
		if !seen[normalized] {
			seen[normalized] = true
			added = append(added, keyword{newID(), in.Kind, in.UserID, in.Platform, strings.TrimSpace(text), in.Note, true, 1, now})
		}
	}
	if len(rows)+len(added) > keywordLimit {
		return nil, problem{409, "keyword_limit"}
	}
	ids := make([]string, 0, len(added))
	for _, row := range added {
		if err := save(b, keywordPrefix+row.ID, row); err != nil {
			return nil, err
		}
		ids = append(ids, row.ID)
	}
	result := keywordAddResult{len(added), len(in.Texts) - len(added)}
	return result, writeAudit(b, audit{Time: now, Actor: actor, Action: "keyword_add", KeywordIDs: ids,
		Added: &result.Added, Skipped: &result.Skipped, Reason: keywordAuditReason(in.Reason, append(rows, added...))})
}

func editKeyword(b *bolt.Bucket, now int64, actor, id string, in keywordEdit) (any, error) {
	if !validID(id) {
		return nil, missing
	}
	if in.Revision < 1 || in.Enabled == nil || in.Note == nil || !validAccountText(*in.Note, 80) || !validKeywordReason(in.Reason) {
		return nil, bad
	}
	var row keyword
	key := keywordPrefix + id
	if err := load(b, key, &row); err != nil {
		return nil, err
	}
	if in.Revision != row.Revision {
		return nil, conflict
	}
	result := keywordRow{keyword: row}
	if row.UserID != "" {
		var user account
		if err := load(b, "user/"+row.UserID, &user); err != nil {
			return nil, err
		}
		result.Username = user.Name
	}
	rows, err := list[keyword](b, keywordPrefix)
	if err != nil {
		return nil, err
	}
	result.Enabled, result.Note, result.Revision, result.UpdatedAt = *in.Enabled, *in.Note, row.Revision+1, now
	if err := save(b, key, result.keyword); err != nil {
		return nil, err
	}
	return result, writeAudit(b, audit{Time: now, Actor: actor, Action: "keyword_update", KeywordIDs: []string{id},
		Reason: keywordAuditReason(in.Reason, rows)})
}

type keywordSyncItem struct {
	Text     string `json:"text"`
	Platform string `json:"platform"`
}

func (s *Server) syncKeywords(w http.ResponseWriter, r *http.Request) {
	s.withDevice(w, r, nil, func(b *bolt.Bucket, d device, now int64) (any, error) {
		if _, err := s.authorize(b, r, &d, now, true); err != nil {
			return nil, err
		}
		rows, err := list[keyword](b, keywordPrefix)
		if err != nil {
			return nil, err
		}
		groups := map[string][]keywordSyncItem{"search": {}, "stop": {}, "forbidden": {}}
		for _, row := range rows {
			if row.Enabled && (row.UserID == "" || row.UserID == d.userID()) {
				groups[row.Kind] = append(groups[row.Kind], keywordSyncItem{row.Text, row.Platform})
			}
		}
		result := make(map[string]any, len(groups)+1)
		for kind, items := range groups {
			slices.SortFunc(items, func(left, right keywordSyncItem) int {
				return cmp.Or(strings.Compare(left.Platform, right.Platform), strings.Compare(left.Text, right.Text))
			})
			result[kind] = items
		}
		data, err := json.Marshal(groups)
		if err != nil {
			return nil, err
		}
		result["digest"] = digest(data)
		return result, nil
	})
}
