package control

import (
	"bytes"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"
)

const keywordsAdmin = "/admin/keywords"
const keywordStatsAdmin = "/admin/keyword-stats"

func keywordReply[T any](t *testing.T, caller actor, method, path string, body any) T {
	t.Helper()
	code, raw, err := caller.send(method, path, body)
	must(t, err)
	if code != 200 {
		t.Fatalf("%s %s: got %d (%s), want 200", method, path, code, raw)
	}
	var out T
	must(t, json.Unmarshal(raw, &out))
	return out
}

func keywordRows(t *testing.T, admin actor) []keywordRow {
	t.Helper()
	return keywordReply[struct{ Keywords []keywordRow }](t, admin, "GET", keywordsAdmin, nil).Keywords
}

func keywordBatch(kind, user, platform string, texts ...string) fields {
	return fields{"kind": kind, "userId": user, "platform": platform, "texts": texts, "note": "", "reason": "词库维护"}
}

func TestKeywordsAdmin(t *testing.T) {
	c := fixture(t, true)
	admin, _, _ := c.actors()
	result := keywordReply[keywordAddResult](t, admin, "POST", keywordsAdmin, keywordBatch("search", "", "", "  Sample\u00a0 Word  ", "sample word"))
	if result != (keywordAddResult{1, 1}) {
		t.Fatalf("unexpected result: %+v", result)
	}
}

func TestKeywordsScopeRevisionAndPrivacy(t *testing.T) {
	c := fixture(t, true)
	admin, firstDevice, secondDevice := c.actors()
	password := secret()
	firstID := admin.create("词库甲", password)
	first, _, _ := firstDevice.login("词库甲", password, secret())
	password = secret()
	secondID := admin.create("词库乙", password)
	second, _, _ := secondDevice.login("词库乙", password, secret())
	for _, caller := range []actor{first, firstDevice, {client: c}} {
		caller.get(keywordsAdmin, 403)
		caller.get(keywordStatsAdmin, 403)
		caller.post(keywordsAdmin, keywordBatch("search", "", "", "不应写入"), 403)
		caller.do("PUT", keywordsAdmin+"/"+newID(), nil, 403)
	}
	admin.get("/keywords", 401)
	noGrant := first
	noGrant.grant = ""
	noGrant.get("/keywords", 403)
	admin.post(keywordsAdmin, keywordBatch("search", newID(), "", "不存在"), 404)
	for _, invalid := range []fields{
		keywordBatch("other", "", "", "词条"), keywordBatch("search", "", "未知平台", "词条"),
		keywordBatch("search", "", "", " \u3000"), keywordBatch("search", "", "", "带\t制表符"),
		keywordBatch("search", "", "", strings.Repeat("长", 41)), keywordBatch("search", "", ""),
	} {
		admin.post(keywordsAdmin, invalid, 400)
	}
	const global = "A2-可见\u3000全局词"
	batch := keywordBatch("search", "", "", global, "a2-可见 全局词")
	batch["reason"] = "复核 A2-可见  全局词"
	if got := keywordReply[keywordAddResult](t, admin, "POST", keywordsAdmin, batch); got != (keywordAddResult{1, 1}) {
		t.Fatalf("unexpected counts: %+v", got)
	}
	for _, batch := range []fields{
		keywordBatch("search", "", "", "Zulu"),
		keywordBatch("search", firstID, "douyin", "甲的搜索词", global),
		keywordBatch("stop", firstID, "", "甲的停用词"),
		keywordBatch("forbidden", secondID, "xhs", "乙的禁用词"),
	} {
		admin.post(keywordsAdmin, batch, 200)
	}
	var row keywordRow
	for _, candidate := range keywordRows(t, admin) {
		if candidate.Text == "甲的搜索词" {
			row = candidate
		}
	}
	if !validID(row.ID) || row.UserID != firstID || row.Username != "词库甲" || !row.Enabled || row.Revision != 1 || row.UpdatedAt != c.clock.Unix() {
		t.Fatalf("wrong keyword row: %+v", row)
	}
	type syncReply struct {
		Search, Stop, Forbidden []keywordSyncItem
		Digest                  string
	}
	sync := func(caller actor) syncReply { return keywordReply[syncReply](t, caller, "GET", "/keywords", nil) }
	baseline := sync(first)
	if len(baseline.Digest) != 64 || !slices.Equal(keywordTexts(baseline.Search), []string{global, "Zulu", global, "甲的搜索词"}) ||
		len(baseline.Stop) != 1 || baseline.Stop[0].Text != "甲的停用词" || len(baseline.Forbidden) != 0 {
		t.Fatalf("wrong first user's snapshot: %+v", baseline)
	}
	other := sync(second)
	if len(other.Search) != 2 || len(other.Stop) != 0 || len(other.Forbidden) != 1 || other.Forbidden[0] != (keywordSyncItem{"乙的禁用词", "xhs"}) {
		t.Fatalf("wrong second user's snapshot: %+v", other)
	}
	path := keywordsAdmin + "/" + row.ID
	edit := fields{"revision": 1, "enabled": true, "note": "更新备注", "reason": "核对用途"}
	changed := keywordReply[keywordRow](t, admin, "PUT", path, edit)
	if changed.Revision != 2 || changed.Note != "更新备注" || changed.Text != row.Text || sync(first).Digest != baseline.Digest {
		t.Fatalf("editing only the note changed the sync: %+v", changed)
	}
	if out := admin.do("PUT", path, edit, 409); out.Error != "state_conflict" {
		t.Fatal(out.Error)
	}
	edit["revision"], edit["enabled"], edit["reason"] = 2, false, "停用甲的搜索词"
	admin.do("PUT", path, edit, 200)
	disabled := sync(first)
	if len(disabled.Search) != 3 || disabled.Digest == baseline.Digest || sync(second).Digest != other.Digest {
		t.Fatalf("wrong snapshot after disabling: %+v", disabled)
	}
	if got := keywordReply[keywordAddResult](t, admin, "POST", keywordsAdmin, keywordBatch("search", firstID, "douyin", "甲的搜索词")); got != (keywordAddResult{0, 1}) {
		t.Fatalf("inactive words must still be duplicates: %+v", got)
	}
	edit["revision"], edit["enabled"] = 3, true
	admin.do("PUT", path, edit, 200)
	if restored := sync(first); restored.Digest != baseline.Digest || !slices.Equal(keywordTexts(restored.Search), keywordTexts(baseline.Search)) {
		t.Fatalf("restoring content did not restore its digest and order: %+v", restored)
	}
	code, raw, err := admin.send("GET", "/admin/users", nil)
	must(t, err)
	if code != 200 || !bytes.Contains(raw, []byte(row.ID)) || !bytes.Contains(raw, []byte("已隐去")) {
		t.Fatal("keyword audit evidence missing")
	}
	for _, private := range []string{global, "A2-可见  全局词", "甲的搜索词", "更新备注", "乙的禁用词", v2 + keywordsAdmin} {
		if bytes.Contains(raw, []byte(private)) {
			t.Fatal("keyword data leaked into the dashboard")
		}
	}
}

func keywordTexts(items []keywordSyncItem) []string {
	texts := make([]string, 0, len(items))
	for _, item := range items {
		texts = append(texts, item.Text)
	}
	return texts
}

func TestKeywordsTotalLimit(t *testing.T) {
	c := fixture(t, true)
	admin, _, _ := c.actors()
	for start := 0; start < 4999; start += 100 {
		var texts []string
		for index := start; index < min(start+100, 4999); index++ {
			texts = append(texts, fmt.Sprintf("词条 %04d", index))
		}
		admin.post(keywordsAdmin, keywordBatch("search", "", "", texts...), 200)
	}
	if out := admin.post(keywordsAdmin, keywordBatch("stop", "", "", "待添加一", "待添加二"), 409); out.Error != "keyword_limit" {
		t.Fatal(out.Error)
	}
	admin.post(keywordsAdmin, keywordBatch("stop", "", "", "待添加三"), 200)
	if got := keywordReply[keywordAddResult](t, admin, "POST", keywordsAdmin, keywordBatch("search", "", "", "词条 0000")); got != (keywordAddResult{0, 1}) {
		t.Fatalf("duplicates should not consume capacity: %+v", got)
	}
	if rows := keywordRows(t, admin); len(rows) != 5000 {
		t.Fatalf("unexpected total: %d", len(rows))
	}
}

func keywordTerm(term string, videos, reads, eligible, matches, saved int) fields {
	return fields{"term": term, "videos": videos, "reads": reads, "eligible": eligible, "matches": matches, "saved": saved}
}

func TestKeywordsReport(t *testing.T) {
	c := fixture(t, true)
	c.clock = time.Date(2026, 12, 28, 15, 59, 55, 0, time.UTC)
	admin, firstDevice, secondDevice := c.actors()
	password := secret()
	firstID := admin.create("统计甲", password)
	first, _, _ := firstDevice.login("统计甲", password, secret())
	password = secret()
	secondID := admin.create("统计乙", password)
	second, _, _ := secondDevice.login("统计乙", password, secret())
	start := func(caller actor, platform, mode string) response {
		in := fields{"requestId": newID(), "platform": platform, "mode": mode, "target": 3, "filter": "local_any"}
		return caller.claim(caller.post("/acquisitions", in, 200).ID, 0, 200)
	}
	job := start(first, "douyin", "keyword")
	otherJob := start(second, "douyin", "keyword")
	path := "/acquisitions/" + job.ID + "/keywords"
	report := func(attempt string, terms ...fields) fields { return fields{"attemptId": attempt, "terms": terms} }
	const term = "最近私有词-a2"
	tally := keywordTerm(term, 4, 20, 9, 3, 2)
	second.post(path, report(job.Attempt, tally), 404)
	first.post("/acquisitions/"+otherJob.ID+"/keywords", report(otherJob.Attempt, tally), 404)
	noGrant := first
	noGrant.grant = ""
	noGrant.post(path, report(job.Attempt, tally), 403)
	if out := first.post(path, report(newID(), tally), 409); out.Error != "state_conflict" {
		t.Fatal(out.Error)
	}
	invalid := []fields{
		report(job.Attempt), report(job.Attempt, keywordTerm("\u3000", 0, 0, 0, 0, 0)),
		report(job.Attempt, keywordTerm(term, -1, 0, 0, 0, 0)), report(job.Attempt, keywordTerm(term, 0, 0, 0, 0, 1000001)),
		report(job.Attempt, tally, keywordTerm(strings.ToUpper(term), 1, 1, 1, 1, 1)),
		report(job.Attempt, tally, tally, tally, tally, tally, tally),
		report(job.Attempt, fields{"term": term, "videos": 1, "reads": 1, "eligible": 1, "matches": 1}),
		report(job.Attempt, fields{"term": term, "videos": 1, "reads": 1, "eligible": 1, "matches": 1, "saved": nil}),
		report(job.Attempt, fields{"term": term, "videos": 1, "reads": 1, "eligible": 1, "matches": 1, "saved": 1, "extra": 1}),
		{"attemptId": job.Attempt, "terms": []fields{tally}, "platform": "douyin"},
	}
	for _, body := range invalid {
		first.post(path, body, 400)
	}
	stats := func() []keywordStat {
		return keywordReply[struct{ Stats []keywordStat }](t, admin, "GET", keywordStatsAdmin, nil).Stats
	}
	if len(stats()) != 0 {
		t.Fatal("invalid reports left partial stats")
	}
	first.post(path, report(job.Attempt, tally), 200)
	second.post("/acquisitions/"+otherJob.ID+"/keywords", report(otherJob.Attempt, keywordTerm(term, 1000000, 10, 5, 2, 1)), 200)
	c.clock = c.clock.Add(10 * time.Second)
	next := report(job.Attempt, keywordTerm("  "+strings.ToUpper(term)+"  ", 3, 25, 8, 7, 1), keywordTerm("次日补充词", 1, 0, 0, 0, 0))
	first.post(path, next, 200)
	first.post(path, next, 200)
	peer := start(first, "douyin", "peer")
	first.post("/acquisitions/"+peer.ID+"/keywords", report(peer.Attempt, tally), 400)
	newJob := start(first, "douyin", "keyword")
	first.post("/acquisitions/"+newJob.ID+"/keywords", report(newJob.Attempt, tally), 200)
	newJob2 := start(first, "douyin", "keyword")
	first.post("/acquisitions/"+newJob2.ID+"/keywords", report(newJob2.Attempt, tally), 200)
	got := stats()
	want := map[keywordStatKey]keywordCounts[int64]{
		{firstID, "douyin", term, "2026-12-28"}:    {4, 25, 9, 7, 2},
		{secondID, "douyin", term, "2026-12-28"}:   {1000000, 10, 5, 2, 1},
		{firstID, "douyin", "次日补充词", "2026-12-28"}: {1, 0, 0, 0, 0},
		{firstID, "douyin", term, "2026-12-29"}:    {8, 40, 18, 6, 4},
	}
	if len(got) != len(want) {
		t.Fatalf("wrong number of groups: %+v", got)
	}
	for _, item := range got {
		if counts, ok := want[item.keywordStatKey]; !ok || counts != item.keywordCounts {
			t.Fatalf("wrong counter total: %+v", item)
		}
	}
	code, raw, err := admin.send("GET", "/admin/users", nil)
	must(t, err)
	if code != 200 || bytes.Contains(raw, []byte(term)) || bytes.Contains(raw, []byte(path)) {
		t.Fatal("keyword report leaked into the dashboard")
	}
	c.clock = c.clock.AddDate(0, 0, 29)
	if aged := stats(); len(aged) != 1 || aged[0].Date != "2026-12-29" {
		t.Fatalf("expected only the oldest day within 30 days: %+v", aged)
	}
	c.clock = c.clock.AddDate(0, 0, 1)
	if aged := stats(); len(aged) != 0 {
		t.Fatalf("old stats should be hidden: %+v", aged)
	}
}
