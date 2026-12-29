package control

import (
	"bytes"
	"encoding/json"
	"net/http"
	"testing"
	"time"

	bolt "go.etcd.io/bbolt"
)

const inboxTestPath = "/inbox/"

func claimTestInbox(t *testing.T, caller actor, accountID string) (string, int64) {
	t.Helper()
	status, raw, err := caller.send(http.MethodPost, inboxTestPath+"claim", fields{"account": accountID})
	must(t, err)
	if status != http.StatusOK {
		t.Fatalf("claim: got %d, want 200", status)
	}
	var out struct {
		Ticket  string
		LeaseMs int64
	}
	must(t, json.Unmarshal(raw, &out))
	if out.Ticket == "" || out.LeaseMs <= 0 || out.LeaseMs > leaseSeconds*1000 {
		t.Fatal("invalid inbox lease")
	}
	return out.Ticket, out.LeaseMs
}

func TestInboxClaimOwnership(t *testing.T) {
	c := inProcessControlFixture(t)
	admin, firstDevice, secondDevice := c.actors()
	first := c.platformActor("甲", admin, firstDevice)
	second := c.platformActor("乙", admin, secondDevice)
	row := accountSample(c.clock)
	accountID := accountReply(t, first, "POST", syncAccountsPath, accountBatch(row))[0].ID
	claim := fields{"account": accountID}
	firstDevice.post(inboxTestPath+"claim", claim, 401)
	wrongDevice := first
	wrongDevice.device = secondDevice.device
	wrongDevice.post(inboxTestPath+"claim", claim, 401)
	noGrant := first
	noGrant.grant = ""
	if out := noGrant.post(inboxTestPath+"claim", claim, 403); out.Error != "invalid_grant" {
		t.Fatal(out.Error)
	}
	claimTestInbox(t, first, accountID)
	if out := second.post(inboxTestPath+"claim", claim, 404); out.Error != "not_found" {
		t.Fatal(out.Error)
	}
	otherID := accountReply(t, second, "POST", syncAccountsPath, accountBatch(row))[0].ID
	if out := second.post(inboxTestPath+"claim", fields{"account": otherID}, 409); out.Error != "inbox_in_use" {
		t.Fatal(out.Error)
	}
	row["platform"] = "xhs"
	unsupported := accountReply(t, first, "POST", syncAccountsPath, accountBatch(row))[0].ID
	if out := first.post(inboxTestPath+"claim", fields{"account": unsupported}, 404); out.Error != "not_found" {
		t.Fatal(out.Error)
	}
}

func releaseTestInbox(t *testing.T, caller actor, ticket string) {
	t.Helper()
	status, raw, err := caller.send("POST", inboxTestPath+"release", fields{"ticket": ticket})
	must(t, err)
	if status != 200 || string(bytes.TrimSpace(raw)) != `{"ok":true}` {
		t.Fatalf("release: unexpected response status %d", status)
	}
}

func renewTestInbox(t *testing.T, caller actor, ticket string, expected int64) {
	t.Helper()
	status, raw, err := caller.send("POST", inboxTestPath+"renew", fields{"ticket": ticket})
	must(t, err)
	var out map[string]int64
	if status != 200 || json.Unmarshal(raw, &out) != nil || len(out) != 1 || out["leaseMs"] != expected {
		t.Fatalf("renew: got %d and %v, want 200 and %d ms", status, out, expected)
	}
}

func TestInboxLeaseLifecycle(t *testing.T) {
	c := inProcessControlFixture(t)
	admin, firstDevice, secondDevice := c.actors()
	oldPassword, password := secret(), secret()
	admin.create("甲", oldPassword)
	first, firstSession, _ := firstDevice.login("甲", oldPassword, password)
	second, _, _ := secondDevice.login("甲", password, "")
	otherSession, _, _ := firstDevice.login("甲", password, "")
	accountID := accountReply(t, first, "POST", syncAccountsPath, accountBatch(accountSample(c.clock)))[0].ID
	ticket, duration := claimTestInbox(t, first, accountID)
	if duration != leaseSeconds*1000 {
		t.Fatal("wrong initial lease duration")
	}
	claim := fields{"account": accountID}
	old := fields{"ticket": ticket}
	if out := second.post(inboxTestPath+"claim", claim, 409); out.Error != "inbox_in_use" {
		t.Fatal(out.Error)
	}
	second.post(inboxTestPath+"renew", old, 401)
	otherSession.post(inboxTestPath+"renew", old, 401)
	releaseTestInbox(t, otherSession, ticket)
	releaseTestInbox(t, second, ticket)
	second.post(inboxTestPath+"claim", claim, 409)
	rotated, _ := claimTestInbox(t, otherSession, accountID)
	if rotated == ticket {
		t.Fatal("ticket was not rotated")
	}
	first.post(inboxTestPath+"renew", old, 401)
	otherSession.post(inboxTestPath+"renew", old, 401)
	first.post(inboxTestPath+"renew", fields{"ticket": rotated}, 401)
	for renewal := 0; renewal < 5; renewal++ {
		c.clock = c.clock.Add(80 * time.Second)
		renewTestInbox(t, otherSession, rotated, leaseSeconds*1000)
	}
	c.clock = c.clock.Add(leaseSeconds * time.Second)
	otherSession.post(inboxTestPath+"renew", fields{"ticket": rotated}, 401)
	later, _ := claimTestInbox(t, second, accountID)
	for _, stale := range []string{ticket, rotated} {
		releaseTestInbox(t, first, stale)
		releaseTestInbox(t, otherSession, stale)
	}
	renewTestInbox(t, second, later, leaseSeconds*1000)
	releaseTestInbox(t, second, later)
	releaseTestInbox(t, second, later)
	second.post(inboxTestPath+"renew", fields{"ticket": later}, 401)
	c.clock = time.Unix(firstSession.GrantUntil-20, 0)
	nearDeadline, duration := claimTestInbox(t, first, accountID)
	if duration != 20000 {
		t.Fatalf("claim lease exceeds grant: %d", duration)
	}
	c.clock = c.clock.Add(time.Second)
	renewTestInbox(t, first, nearDeadline, 19000)
	c.clock = c.clock.Add(19 * time.Second)
	first.post(inboxTestPath+"renew", fields{"ticket": nearDeadline}, 401)
}

func TestInboxLeaseRevocationAndPrivacy(t *testing.T) {
	c := inProcessControlFixture(t)
	admin, device, _ := c.actors()
	oldPassword, password := secret(), secret()
	admin.create("甲", oldPassword)
	first, firstSession, _ := device.login("甲", oldPassword, password)
	row := accountSample(c.clock)
	account := accountReply(t, first, "POST", syncAccountsPath, accountBatch(row))[0]
	ticket, _ := claimTestInbox(t, first, account.ID)
	policy := fields{"revision": account.Revision, "paused": true, "reason": "复核", "limits": account.Limits}
	admin.do("PUT", adminAccountsPath+"/"+account.ID, policy, 200)
	if out := first.post(inboxTestPath+"claim", fields{"account": account.ID}, 403); out.Error != "account_paused" {
		t.Fatal(out.Error)
	}
	if out := first.post(inboxTestPath+"renew", fields{"ticket": ticket}, 403); out.Error != "account_paused" {
		t.Fatal(out.Error)
	}
	policy["paused"], policy["revision"] = false, account.Revision+1
	admin.do("PUT", adminAccountsPath+"/"+account.ID, policy, 200)
	admin.post("/admin/sessions/"+firstSession.Session+"/revoke", fields{"reason": "终止测试会话"}, 200)
	first.post(inboxTestPath+"renew", fields{"ticket": ticket}, 401)
	second, secondSession, _ := device.login("甲", password, "")
	current, _ := claimTestInbox(t, second, account.ID)
	renewTestInbox(t, second, current, leaseSeconds*1000)
	second.post("/platform-accounts/renew", fields{"ticket": current, "sha256": digest([]byte("program"))}, 404)
	admin.access(secondSession.User, false)
	second.post(inboxTestPath+"renew", fields{"ticket": current}, 401)
	second.post(inboxTestPath+"claim", fields{"account": account.ID}, 401)

	_, err := c.api.update(func(b *bolt.Bucket, _ int64) (any, error) {
		var lease inboxLease
		key := inboxLeasePrefix + digest([]byte(account.Platform+"/"+account.Owner))
		if err := load(b, key, &lease); err != nil {
			return nil, err
		}
		if lease.Purpose != "inbox" || lease.Account != account.ID || lease.TicketHash != digest([]byte(current)) {
			t.Error("lease missing inbox purpose, account binding, or ticket digest")
		}
		var check func(*bolt.Bucket) error
		check = func(bucket *bolt.Bucket) error {
			return bucket.ForEach(func(key, value []byte) error {
				if nested := bucket.Bucket(key); nested != nil {
					if string(key) == "client-requests" && nested.Sequence() != 0 {
						t.Error("inbox traffic entered client request history")
					}
					return check(nested)
				}
				for _, secret := range []string{ticket, current, account.Owner, row["nickname"].(string)} {
					if bytes.Contains(key, []byte(secret)) || (string(key) != platformAccountPrefix+account.ID && bytes.Contains(value, []byte(secret))) {
						t.Error("private inbox data persisted outside the platform account record")
					}
				}
				return nil
			})
		}
		return nil, check(b)
	})
	must(t, err)
}

func TestInboxLeaseConcurrent(t *testing.T) {
	c := inProcessControlFixture(t)
	admin, firstDevice, secondDevice := c.actors()
	first := c.platformActor("甲", admin, firstDevice)
	second := c.platformActor("乙", admin, secondDevice)
	batch := accountBatch(accountSample(c.clock))
	type outcome struct {
		status int
		body   []byte
		err    error
	}
	start := make(chan struct{})
	results := make(chan outcome, 2)
	for _, caller := range []actor{first, second} {
		id := accountReply(t, caller, "POST", syncAccountsPath, batch)[0].ID
		go func() {
			<-start
			status, body, err := caller.send("POST", inboxTestPath+"claim", fields{"account": id})
			results <- outcome{status, body, err}
		}()
	}
	close(start)
	counts := map[int]int{}
	for range 2 {
		result := <-results
		must(t, result.err)
		counts[result.status]++
		if result.status == 409 && string(bytes.TrimSpace(result.body)) != `{"error":"inbox_in_use"}` {
			t.Fatal("conflict response contains more than the public error")
		}
	}
	if counts[200] != 1 || counts[409] != 1 {
		t.Fatalf("got %v, want one claim and one conflict", counts)
	}
}
