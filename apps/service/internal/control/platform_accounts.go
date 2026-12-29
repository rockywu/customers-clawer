package control

import (
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	bolt "go.etcd.io/bbolt"
)

const platformAccountPrefix = "platform-account/"
const adminPlatformAccountsPath = v2 + "/admin/platform-accounts"

var beijingTime = time.FixedZone("UTC+8", 8*60*60)

type platformAccountUsage struct {
	Lead    int `json:"lead"`
	Comment int `json:"comment"`
	Message int `json:"message"`
}

type platformAccountLimits struct {
	platformAccountUsage
	IntervalMin int `json:"intervalMin"`
	IntervalMax int `json:"intervalMax"`
}

type platformAccountPolicy struct {
	ID       string                `json:"id"`
	Platform string                `json:"platform"`
	Owner    string                `json:"owner"`
	Paused   bool                  `json:"paused"`
	Reason   string                `json:"reason"`
	Limits   platformAccountLimits `json:"limits"`
	Revision int                   `json:"revision"`
}

type platformAccount struct {
	platformAccountPolicy
	UserID     string               `json:"userId"`
	Nickname   string               `json:"nickname"`
	VerifiedAt int64                `json:"verifiedAt"`
	Health     string               `json:"health"`
	Day        string               `json:"day"`
	Used       platformAccountUsage `json:"used"`
	SyncedAt   int64                `json:"syncedAt"`
}

type platformAccountSync struct {
	Platform   string  `json:"platform"`
	Owner      string  `json:"owner"`
	Nickname   *string `json:"nickname"`
	VerifiedAt int64   `json:"verifiedAt"`
	Health     string  `json:"health"`
	Day        string  `json:"day"`
	Used       struct {
		Lead    *int `json:"lead"`
		Comment *int `json:"comment"`
		Message *int `json:"message"`
	} `json:"used"`
}

func validAccountText(value string, maxRunes int) bool {
	return utf8.RuneCountInString(value) <= maxRunes && !strings.ContainsFunc(value, unicode.IsControl)
}

func accountDay(now int64) time.Time { return time.Unix(now, 0).In(beijingTime) }

func (in platformAccountSync) valid(today, yesterday string) bool {
	if (in.Platform != "douyin" && in.Platform != "kuaishou" && in.Platform != "xhs") ||
		strings.TrimSpace(in.Owner) == "" || !validAccountText(in.Owner, 128) || in.Nickname == nil || !validAccountText(*in.Nickname, 80) ||
		in.VerifiedAt <= 0 || (in.Health != "ok" && in.Health != "verify" && in.Health != "relogin") ||
		(in.Day != today && in.Day != yesterday) {
		return false
	}
	for _, count := range []*int{in.Used.Lead, in.Used.Comment, in.Used.Message} {
		if count == nil || *count < 0 || *count > 100000 {
			return false
		}
	}
	return true
}

func (s *Server) syncPlatformAccounts(w http.ResponseWriter, r *http.Request) {
	d, ok := s.enrolled(r)
	if !ok {
		respond(w, nil, denied)
		return
	}
	var in struct {
		Accounts []platformAccountSync `json:"accounts"`
	}
	if !readLimited(w, r, &in, 64<<10) {
		return
	}
	value, err := s.update(func(b *bolt.Bucket, now int64) (any, error) {
		if _, err := s.authorize(b, r, &d, now, true); err != nil {
			return nil, err
		}
		if len(in.Accounts) == 0 || len(in.Accounts) > 50 {
			return nil, bad
		}
		day := accountDay(now)
		today, yesterday := day.Format(time.DateOnly), day.AddDate(0, 0, -1).Format(time.DateOnly)
		policies := make([]platformAccountPolicy, 0, len(in.Accounts))
		seen := make(map[string]bool, len(in.Accounts))
		userID := d.userID()
		for _, entry := range in.Accounts {
			if !entry.valid(today, yesterday) {
				return nil, bad
			}
			id := digest([]byte(userID + "/" + entry.Platform + "/" + entry.Owner))[:32]
			if seen[id] {
				return nil, bad
			}
			seen[id] = true
			key := platformAccountPrefix + id
			var account platformAccount
			if err := load(b, key, &account); errors.Is(err, missing) {
				account = platformAccount{UserID: userID, platformAccountPolicy: platformAccountPolicy{
					ID: id, Platform: entry.Platform, Owner: entry.Owner, Revision: 1,
					Limits: platformAccountLimits{platformAccountUsage{200, 50, 50}, 50, 100},
				}}
			} else if err != nil {
				return nil, err
			} else if account.UserID != userID || account.Platform != entry.Platform || account.Owner != entry.Owner {
				return nil, conflict
			}
			account.Nickname, account.Health = *entry.Nickname, entry.Health
			account.VerifiedAt, account.SyncedAt = entry.VerifiedAt, now
			used := platformAccountUsage{*entry.Used.Lead, *entry.Used.Comment, *entry.Used.Message}
			if entry.Day > account.Day {
				account.Day, account.Used = entry.Day, used
			} else if entry.Day == account.Day {
				account.Used = platformAccountUsage{max(account.Used.Lead, used.Lead), max(account.Used.Comment, used.Comment), max(account.Used.Message, used.Message)}
			}
			if err := save(b, key, account); err != nil {
				return nil, err
			}
			policies = append(policies, account.platformAccountPolicy)
		}
		return map[string]any{"accounts": policies}, nil
	})
	respond(w, value, err)
}

func checkPlatformAccount(b *bolt.Bucket, userID, platform, id string) error {
	_, err := activePlatformAccount(b, userID, platform, id)
	return err
}

func activePlatformAccount(b *bolt.Bucket, userID, platform, id string) (platformAccount, error) {
	var row platformAccount
	if !validID(id) {
		return row, missing
	}
	if err := load(b, platformAccountPrefix+id, &row); err != nil {
		return row, err
	}
	if row.UserID != userID || row.Platform != platform {
		return row, missing
	}
	if row.Paused {
		return row, problem{403, "account_paused"}
	}
	return row, nil
}

func (limits platformAccountLimits) valid() bool {
	return limits.Lead >= 0 && limits.Lead <= 10000 && limits.Comment >= 0 && limits.Comment <= 200 &&
		limits.Message >= 0 && limits.Message <= 200 && limits.IntervalMin >= 50 && limits.IntervalMin <= 3600 &&
		limits.IntervalMax >= limits.IntervalMin && limits.IntervalMax <= 7200
}

func (s *Server) adminPlatformAccounts(w http.ResponseWriter, r *http.Request, actor string) {
	if r.Method == http.MethodGet {
		if !readRequest(w, r, nil) {
			return
		}
		value, err := s.update(listPlatformAccounts)
		respond(w, value, err)
		return
	}
	var in struct {
		Revision int                    `json:"revision"`
		Paused   *bool                  `json:"paused"`
		Limits   *platformAccountLimits `json:"limits"`
		Reason   string                 `json:"reason"`
	}
	in.Limits = &platformAccountLimits{platformAccountUsage{-1, -1, -1}, -1, -1}
	if !readRequest(w, r, &in) {
		return
	}
	reason := strings.TrimSpace(in.Reason)
	if in.Revision < 1 || in.Paused == nil || in.Limits == nil || !in.Limits.valid() || reason == "" || !validAccountText(in.Reason, 160) {
		respond(w, nil, bad)
		return
	}
	id := r.PathValue("id")
	if !validID(id) {
		respond(w, nil, missing)
		return
	}
	value, err := s.update(func(b *bolt.Bucket, now int64) (any, error) {
		key := platformAccountPrefix + id
		var row platformAccount
		if err := load(b, key, &row); err != nil {
			return nil, err
		}
		if in.Revision != row.Revision {
			return nil, conflict
		}
		before := row.Revision
		if *in.Paused && !row.Paused {
			if _, err := interruptMatching(b, row.UserID, func(rec record) bool { return rec.Account == id }); err != nil {
				return nil, err
			}
		}
		row.Paused, row.Limits, row.Reason, row.Revision = *in.Paused, *in.Limits, reason, before+1
		if err := save(b, key, row); err != nil {
			return nil, err
		}
		redactions := []string{row.Owner, "[已隐去]"}
		if row.Nickname != "" {
			redactions = append(redactions, row.Nickname, "[已隐去]")
		}
		auditReason := strings.NewReplacer(redactions...).Replace(reason)
		if err := writeAudit(b, audit{Time: now, Actor: actor, Action: "platform_account_update", Account: id, Reason: auditReason, Before: before, After: row.Revision}); err != nil {
			return nil, err
		}
		return row.platformAccountPolicy, nil
	})
	respond(w, value, err)
}

func listPlatformAccounts(b *bolt.Bucket, now int64) (any, error) {
	accounts, err := list[platformAccount](b, platformAccountPrefix)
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
	type row struct {
		platformAccount
		Username string `json:"username"`
	}
	rows := make([]row, 0, len(accounts))
	for _, account := range accounts {
		rows = append(rows, row{account, names[account.UserID]})
	}
	return map[string]any{"accounts": rows, "serverDay": accountDay(now).Format(time.DateOnly)}, nil
}
