package control

import (
	"cmp"
	"encoding/json"
	"net/http"
	"slices"
	"strings"
	"time"
	"unicode"

	bolt "go.etcd.io/bbolt"
)

const (
	keywordReportPrefix = "keyword-report/"
	keywordDayPrefix    = "keyword-report-day/"
)

type keywordCounts[T int64 | *int64] struct {
	Videos   T `json:"videos"`
	Reads    T `json:"reads"`
	Eligible T `json:"eligible"`
	Matches  T `json:"matches"`
	Saved    T `json:"saved"`
}

type keywordStatKey struct {
	UserID   string `json:"userId"`
	Platform string `json:"platform"`
	Term     string `json:"term"`
	Date     string `json:"date"`
}

type keywordStat struct {
	keywordStatKey
	keywordCounts[int64]
}

type keywordReport struct {
	AttemptID string `json:"attemptId"`
	Terms     []struct {
		Term string `json:"term"`
		keywordCounts[*int64]
	} `json:"terms"`
}

func (s *Server) reportKeywords(w http.ResponseWriter, r *http.Request) {
	d, ok := s.enrolled(r)
	if !ok {
		respond(w, nil, denied)
		return
	}
	var in keywordReport
	if !readLimited(w, r, &in, 128<<10) {
		return
	}
	id := r.PathValue("id")
	value, err := s.update(func(b *bolt.Bucket, now int64) (any, error) {
		if _, err := s.authorize(b, r, &d, now, true); err != nil {
			return nil, err
		}
		rec, err := s.get(b, d, id, now, readJobForStop)
		if err != nil {
			return nil, err
		}
		if rec.Deleted {
			return nil, missing
		}
		if rec.Input.Mode != "keyword" || !validID(in.AttemptID) || len(in.Terms) < 1 || len(in.Terms) > 5 {
			return nil, bad
		}
		if rec.Attempt != in.AttemptID {
			return nil, conflict
		}
		if err := mergeKeywordReport(b, rec, in, now); err != nil {
			return nil, err
		}
		return map[string]bool{"ok": true}, nil
	})
	respond(w, value, err)
}

func mergeKeywordReport(b *bolt.Bucket, rec record, in keywordReport, now int64) error {
	dayKey := keywordDayPrefix + rec.ID
	var day string
	if b.Get([]byte(dayKey)) == nil {
		day = accountDay(now).Format(time.DateOnly)
		if err := save(b, dayKey, day); err != nil {
			return err
		}
	} else if err := load(b, dayKey, &day); err != nil {
		return err
	}
	seen := make(map[string]bool, len(in.Terms))
	for _, row := range in.Terms {
		term := normalizeKeyword(row.Term)
		if term == "" || strings.ContainsFunc(term, unicode.IsControl) || seen[term] {
			return bad
		}
		seen[term] = true
		for _, count := range []*int64{row.Videos, row.Reads, row.Eligible, row.Matches, row.Saved} {
			if count == nil || *count < 0 || *count > 1000000 {
				return bad
			}
		}
		key := keywordReportPrefix + day + "/" + rec.ID + "/" + digest([]byte(term))
		stat := keywordStat{keywordStatKey: keywordStatKey{rec.User, rec.Input.Platform, term, day}}
		if b.Get([]byte(key)) != nil {
			if err := load(b, key, &stat); err != nil {
				return err
			}
		}
		stat.Videos, stat.Reads = max(stat.Videos, *row.Videos), max(stat.Reads, *row.Reads)
		stat.Eligible, stat.Matches = max(stat.Eligible, *row.Eligible), max(stat.Matches, *row.Matches)
		stat.Saved = max(stat.Saved, *row.Saved)
		if err := save(b, key, stat); err != nil {
			return err
		}
	}
	return nil
}

func listKeywordStats(b *bolt.Bucket, now int64) (any, error) {
	day := accountDay(now)
	today := day.Format(time.DateOnly)
	start := keywordReportPrefix + day.AddDate(0, 0, -29).Format(time.DateOnly) + "/"
	end := keywordReportPrefix + day.AddDate(0, 0, 1).Format(time.DateOnly) + "/"
	totals := make(map[keywordStatKey]keywordCounts[int64])
	cursor := b.Cursor()
	for key, value := cursor.Seek([]byte(start)); strings.HasPrefix(string(key), keywordReportPrefix) && string(key) < end; key, value = cursor.Next() {
		var stat keywordStat
		if err := json.Unmarshal(value, &stat); err != nil {
			return nil, err
		}
		total := totals[stat.keywordStatKey]
		total.Videos += stat.Videos
		total.Reads += stat.Reads
		total.Eligible += stat.Eligible
		total.Matches += stat.Matches
		total.Saved += stat.Saved
		totals[stat.keywordStatKey] = total
	}
	stats := make([]keywordStat, 0, len(totals))
	for key, total := range totals {
		stats = append(stats, keywordStat{key, total})
	}
	slices.SortFunc(stats, func(left, right keywordStat) int {
		return cmp.Or(strings.Compare(right.Date, left.Date), strings.Compare(left.UserID, right.UserID),
			strings.Compare(left.Platform, right.Platform), strings.Compare(left.Term, right.Term))
	})
	return map[string]any{"stats": stats, "serverDay": today}, nil
}
