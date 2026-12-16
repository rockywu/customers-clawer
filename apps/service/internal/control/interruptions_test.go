package control

import (
	"encoding/json"
	"testing"
)

func TestInterruptionReceipts(t *testing.T) {
	c := fixture(t, true)
	admin, da, db := c.actors()
	tmp, pw := secret(), secret()
	user := admin.create("report-test", tmp)
	a, _, _ := da.login("report-test", tmp, pw)
	other, _, _ := db.login("report-test", pw, "")
	id := a.post("/acquisitions", input(), 200).ID
	rec := a.claim(id, 0, 200)
	path := "/acquisitions/" + id
	a.post(path+"/events", fields{"attemptId": rec.Attempt, "type": "failed", "seq": 1, "platformVerified": true, "saved": 0}, 200)
	report := fields{"attemptId": rec.Attempt, "reads": 2, "saved": 0, "verified": true, "code": "PLATFORM_VERIFICATION_REQUIRED", "rule": "verification-url", "source": "frame", "steps": []logStep{{"search", 100}, {"list", 150}}}
	url := path + "/interruptions"
	da.post(url, report, 401)
	other.post(url, report, 404)
	admin.create("other-user", tmp)
	stranger, _, _ := da.login("other-user", tmp, secret())
	stranger.post(url, report, 404)
	a, _, _ = da.login("report-test", pw, "")
	a.post(url, fields{"attemptId": newID(), "code": "STOP"}, 409)
	a.post(url, fields{"attemptId": rec.Attempt, "code": "PLATFORM_PRIVATE_CONTENT"}, 400)
	a.post(url, fields{"attemptId": rec.Attempt, "code": "STOP", "keyword": "private"}, 400)
	a.post(url, fields{"attemptId": rec.Attempt, "code": "STOP", "rule": "private"}, 400)
	a.post(url, fields{"attemptId": rec.Attempt, "code": "STOP", "steps": []logStep{{"search", 3}, {"browser", 1}}}, 400)
	a.post(url, report, 200)
	a.post(url, report, 200)
	a.post(url, fields{"attemptId": rec.Attempt, "code": "STOP"}, 409)
	if got := a.get(path, 200); got.Seq != 1 || got.State != "failed" {
		t.Fatal("receipt mutated task")
	}
	a.get("/admin/users", 403)
	status, raw, err := admin.send("GET", "/admin/users", nil)
	must(t, err)
	var dash struct{ Interruptions []interruptionInfo }
	must(t, json.Unmarshal(raw, &dash))
	if status != 200 || len(dash.Interruptions) != 1 {
		t.Fatal("missing or duplicate interruption")
	}
	row := dash.Interruptions[0]
	if row.ID != id || row.User != user || row.Attempt != rec.Attempt || row.Rule != "verification-url" || len(row.Steps) != 2 || row.State != "failed" {
		t.Fatal("lost diagnostic context")
	}
}

func TestRecoveredVerification(t *testing.T) {
	c := fixture(t, true)
	admin, dev, _ := c.actors()
	pw := secret()
	admin.create("recover", pw)
	a, _, _ := dev.login("recover", pw, secret())
	id := a.post("/acquisitions", input(), 200).ID
	rec := a.claim(id, 0, 200)
	path := "/acquisitions/" + id
	a.post(path+"/events", fields{"attemptId": rec.Attempt, "type": "completed", "seq": 1, "platformVerified": true, "saved": 3}, 200)
	url := path + "/interruptions"
	a.post(url, fields{"attemptId": rec.Attempt, "code": "STOP"}, 409)
	report := fields{"attemptId": rec.Attempt, "reads": 10, "saved": 3, "verified": true, "code": "VERIFICATION_RECOVERED", "steps": []logStep{{"recheck", 110}, {"manual", 220}, {"results", 13000}, {"save", 30000}}}
	a.post(url, report, 400)
	report["rule"] = "frame-verification-selector-content"
	a.post(url, report, 200)
	if status := a.get(path, 200); status.State != "completed" || status.Saved != 3 || status.Seq != 1 {
		t.Fatal("recovery log changed task")
	}
}
