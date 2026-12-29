package control

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"
)

const syncAccountsPath = "/platform-accounts/sync"
const adminAccountsPath = "/admin/platform-accounts"

type syncedAccount struct {
	ID       string
	Platform string
	Owner    string
	Paused   bool
	Reason   string
	Limits   map[string]int
	Revision int
	Day      string
	Used     map[string]int
	Username string
}

func accountReply(t *testing.T, caller actor, method, path string, body any) []syncedAccount {
	t.Helper()
	code, raw, err := caller.send(method, path, body)
	must(t, err)
	if code != http.StatusOK {
		t.Fatalf("%s %s: got %d (%s), want 200", method, path, code, raw)
	}
	var out struct{ Accounts []syncedAccount }
	must(t, json.Unmarshal(raw, &out))
	return out.Accounts
}

func accountSample(now time.Time) fields {
	return fields{
		"platform": "douyin", "owner": "platform-owner-private", "nickname": "平台昵称不外泄",
		"verifiedAt": now.Unix(), "health": "ok", "day": now.UTC().Add(8 * time.Hour).Format(time.DateOnly),
		"used": fields{"lead": 3, "comment": 1, "message": 0},
	}
}

func accountBatch(rows ...fields) fields { return fields{"accounts": rows} }

func (c *client) platformActor(name string, admin, device actor) actor {
	password := secret()
	admin.create(name, password)
	user, _, _ := device.login(name, password, secret())
	return user
}

func TestPlatformAccountSyncIdentity(t *testing.T) {
	c := fixture(t, true)
	admin, firstDevice, secondDevice := c.actors()
	first := c.platformActor("甲", admin, firstDevice)
	second := c.platformActor("乙", admin, secondDevice)
	batch := accountBatch(accountSample(c.clock))
	registered := accountReply(t, first, "POST", syncAccountsPath, batch)
	repeated := accountReply(t, first, "POST", syncAccountsPath, batch)
	different := accountReply(t, second, "POST", syncAccountsPath, batch)
	if len(registered) != 1 || len(repeated) != 1 || len(different) != 1 || !validID(registered[0].ID) ||
		repeated[0].ID != registered[0].ID || !validID(different[0].ID) || different[0].ID == registered[0].ID {
		t.Fatal("platform account IDs are not stable and isolated by user")
	}
	if registered[0].Revision != 1 || repeated[0].Revision != 1 || registered[0].Paused ||
		registered[0].Limits["lead"] != 200 || registered[0].Limits["comment"] != 50 || registered[0].Limits["message"] != 50 ||
		registered[0].Limits["intervalMin"] != 50 || registered[0].Limits["intervalMax"] != 100 {
		t.Fatal("wrong initial or repeated sync policy")
	}
}

func TestPlatformAccountSyncValidation(t *testing.T) {
	c := fixture(t, true)
	admin, device, otherDevice := c.actors()
	user := c.platformActor("甲", admin, device)
	row := accountSample(c.clock)
	batch := accountBatch(row)
	device.post(syncAccountsPath, batch, 401)
	stolen := user
	stolen.device = otherDevice.device
	stolen.post(syncAccountsPath, batch, 401)
	withoutGrant := user
	withoutGrant.grant = ""
	if out := withoutGrant.post(syncAccountsPath, batch, 403); out.Error != "invalid_grant" {
		t.Fatal(out.Error)
	}
	user.post(syncAccountsPath, accountBatch(), 400)
	user.post(syncAccountsPath, accountBatch(row, row), 400)
	for _, item := range []struct {
		key string
		val any
	}{
		{"platform", "unknown"}, {"owner", ""}, {"owner", "abc\n123"}, {"owner", strings.Repeat("甲", 129)},
		{"nickname", "abc\u007f"}, {"nickname", strings.Repeat("甲", 81)}, {"nickname", nil}, {"health", "pending"}, {"verifiedAt", nil},
		{"day", "2026-1-01"}, {"day", c.clock.Add(-48 * time.Hour).UTC().Add(8 * time.Hour).Format(time.DateOnly)},
		{"day", c.clock.Add(24 * time.Hour).UTC().Add(8 * time.Hour).Format(time.DateOnly)},
		{"used", fields{"lead": -1, "comment": 0, "message": 0}}, {"used", fields{"lead": 0, "comment": 100001, "message": 0}},
		{"used", fields{"lead": 0, "comment": 0, "message": nil}}, {"used", fields{"lead": 0, "comment": 0}},
		{"used", fields{"lead": 0, "comment": 0, "message": 0, "extra": 0}}, {"extra", true},
	} {
		t.Run(fmt.Sprintf("%s=%v", item.key, item.val), func(t *testing.T) {
			invalid := accountSample(c.clock)
			invalid[item.key] = item.val
			code, _, err := user.send("POST", syncAccountsPath, accountBatch(invalid))
			must(t, err)
			if code != 400 {
				t.Fatalf("invalid sync got %d, want 400", code)
			}
		})
	}
	user.post(syncAccountsPath, fields{"accounts": []fields{row}, "extra": true}, 400)
	many := make([]fields, 51)
	for index := range many {
		many[index] = accountSample(c.clock)
		many[index]["owner"] = fmt.Sprintf("account-%d", index)
	}
	user.post(syncAccountsPath, accountBatch(many...), 400)
	invalid := accountSample(c.clock)
	invalid["health"] = "unknown"
	user.post(syncAccountsPath, accountBatch(many[0], invalid), 400)
	raw, err := json.Marshal(batch)
	must(t, err)
	for _, size := range []int{64 << 10, 64<<10 + 1} {
		body := append(bytes.Clone(raw), bytes.Repeat([]byte(" "), size-len(raw))...)
		req, err := http.NewRequest("POST", c.http.URL+v2+syncAccountsPath, bytes.NewReader(body))
		must(t, err)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+user.token)
		req.Header.Set("X-Device-Token", user.device)
		req.Header.Set("X-Grant-Id", user.grant)
		res, err := c.http.Client().Do(req)
		must(t, err)
		_, err = io.Copy(io.Discard, res.Body)
		must(t, err)
		must(t, res.Body.Close())
		want := 200
		if size > 64<<10 {
			want = 400
		}
		if res.StatusCode != want {
			t.Fatalf("%d-byte request: got %d, want %d", size, res.StatusCode, want)
		}
	}
	rows := accountReply(t, admin, "GET", adminAccountsPath, nil)
	if len(rows) != 1 || rows[0].Owner != row["owner"] || rows[0].Username != "甲" {
		t.Fatal("invalid batch wrote records, or admin listing lacks owner attribution")
	}
	user.post(syncAccountsPath, accountBatch(many[:50]...), 200)
}

func TestPlatformAccountSyncBeijingUsage(t *testing.T) {
	c := fixture(t, true)
	c.clock = time.Date(2026, 12, 28, 15, 59, 0, 0, time.UTC)
	admin, device, _ := c.actors()
	user := c.platformActor("甲", admin, device)
	row := accountSample(c.clock)
	user.post(syncAccountsPath, accountBatch(row), 200)
	row["used"] = fields{"lead": 1, "comment": 2, "message": 0}
	user.post(syncAccountsPath, accountBatch(row), 200)
	assertUsage := func(day string, lead, comment int) {
		t.Helper()
		rows := accountReply(t, admin, "GET", adminAccountsPath, nil)
		if len(rows) != 1 || rows[0].Day != day || rows[0].Used["lead"] != lead || rows[0].Used["comment"] != comment {
			t.Fatalf("unexpected day/use: %+v", rows)
		}
	}
	assertUsage("2026-12-28", 3, 2)
	c.clock = c.clock.Add(time.Minute)
	newDay := accountSample(c.clock)
	newDay["used"] = fields{"lead": 0, "comment": 1, "message": 0}
	user.post(syncAccountsPath, accountBatch(newDay), 200)
	row["used"] = fields{"lead": 100, "comment": 100, "message": 0}
	user.post(syncAccountsPath, accountBatch(row), 200)
	assertUsage("2026-12-29", 0, 1)
}

func TestPlatformAccountPolicyLifecycle(t *testing.T) {
	c := fixture(t, true)
	admin, firstDevice, secondDevice := c.actors()
	first := c.platformActor("甲", admin, firstDevice)
	second := c.platformActor("乙", admin, secondDevice)
	row := accountSample(c.clock)
	otherRow := accountSample(c.clock)
	otherRow["owner"] = "other-platform-owner"
	accounts := accountReply(t, first, "POST", syncAccountsPath, accountBatch(row, otherRow))
	mainID, otherID := accounts[0].ID, accounts[1].ID
	acquisition := func(id, platform string) fields {
		return fields{"requestId": newID(), "account": id, "platform": platform, "mode": "keyword", "target": 3, "filter": "local_any"}
	}
	second.post("/acquisitions", acquisition(mainID, "douyin"), 404)
	first.post("/acquisitions", acquisition(mainID, "kuaishou"), 404)
	first.post("/acquisitions", acquisition(newID(), "douyin"), 404)
	first.post("/acquisitions", acquisition("", "douyin"), 404)
	nullAccount := acquisition("", "douyin")
	nullAccount["account"] = nil
	first.post("/acquisitions", nullAccount, 404)
	first.get(adminAccountsPath, 403)
	path := adminAccountsPath + "/" + mainID
	limits := fields{"lead": 10000, "comment": 0, "message": 200, "intervalMin": 3600, "intervalMax": 7200}
	policy := fields{"revision": 1, "paused": true, "limits": limits, "reason": "核对平台状态"}
	first.do("PUT", path, policy, 403)
	for _, bounds := range []struct {
		key string
		val any
	}{
		{"lead", 10001}, {"comment", -1}, {"message", 201}, {"intervalMin", 3601}, {"intervalMin", 49},
		{"intervalMax", 3599}, {"intervalMax", 7201}, {"comment", nil},
	} {
		original := limits[bounds.key]
		limits[bounds.key] = bounds.val
		admin.do("PUT", path, policy, 400)
		limits[bounds.key] = original
	}
	policy["reason"] = " "
	admin.do("PUT", path, policy, 400)
	policy["reason"] = "核对平台状态 " + row["owner"].(string) + " " + row["nickname"].(string)
	input := acquisition(mainID, "douyin")
	run := first.claim(first.post("/acquisitions", input, 200).ID, 0, 200)
	ready := first.post("/acquisitions", acquisition(mainID, "douyin"), 200)
	other := first.claim(first.post("/acquisitions", acquisition(otherID, "douyin"), 200).ID, 0, 200)
	old := first.claim(first.post("/acquisitions", fields{"requestId": newID(), "platform": "douyin", "mode": "keyword", "target": 3, "filter": "local_any"}, 200).ID, 0, 200)
	admin.do("PUT", path, policy, 200)
	if out := admin.do("PUT", path, policy, 409); out.Error != "state_conflict" {
		t.Fatal(out.Error)
	}
	for _, in := range []fields{input, acquisition(mainID, "douyin")} {
		if out := first.post("/acquisitions", in, 403); out.Error != "account_paused" {
			t.Fatal(out.Error)
		}
	}
	for _, job := range []response{run, ready} {
		if out := first.claim(job.ID, 0, 403); out.Error != "account_paused" {
			t.Fatal(out.Error)
		}
	}
	for _, check := range []struct{ id, state string }{{run.ID, "stopping"}, {ready.ID, "ready"}, {other.ID, "running"}, {old.ID, "running"}} {
		if out := first.get("/acquisitions/"+check.id, 200); out.State != check.state {
			t.Fatalf("task state %s, want %s", out.State, check.state)
		}
	}
	releasePath := c.dir + "/current.json"
	must(t, os.Rename(releasePath, releasePath+".saved"))
	if out := first.claim(run.ID, 0, 403); out.Error != "account_paused" {
		t.Fatal(out.Error)
	}
	firstDevice.ack(run, 200)
	must(t, os.Rename(releasePath+".saved", releasePath))
	synced := accountReply(t, first, "POST", syncAccountsPath, accountBatch(row))
	if len(synced) != 1 || !synced[0].Paused || synced[0].Revision != 2 || synced[0].Limits["message"] != 200 || synced[0].Reason == "" {
		t.Fatal("sync changed admin policy")
	}
	policy["revision"], policy["paused"], policy["reason"] = 2, false, "确认恢复"
	admin.do("PUT", path, policy, 200)
	if out := first.get("/acquisitions/"+run.ID, 200); out.State != "interrupted" {
		t.Fatal("enabling restarted task")
	}
	first.claim(ready.ID, 0, 200)
	code, raw, err := admin.send("GET", "/admin/users", nil)
	must(t, err)
	if code != 200 || bytes.Contains(raw, []byte(row["owner"].(string))) || bytes.Contains(raw, []byte(row["nickname"].(string))) || bytes.Contains(raw, []byte(syncAccountsPath)) {
		t.Fatal("sync or platform identity was exposed in admin request history or audit")
	}
	var dashboard struct {
		Audit []struct {
			Account, Reason string
			Before, After   int
		}
	}
	must(t, json.Unmarshal(raw, &dashboard))
	if len(dashboard.Audit) != 4 || dashboard.Audit[0].Account != mainID || dashboard.Audit[0].Before != 2 || dashboard.Audit[0].After != 3 ||
		dashboard.Audit[1].Account != mainID || dashboard.Audit[1].Before != 1 || dashboard.Audit[1].After != 2 || !strings.Contains(dashboard.Audit[1].Reason, "核对平台状态") {
		t.Fatal("missing policy audit or rejected edits wrote audit entries")
	}
}
