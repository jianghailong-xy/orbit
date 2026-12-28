package main

import (
	"encoding/json"
	"testing"
)

// The apiserver says `sandboxEnabled` on a claim and on every session of a reclaim only while Orbit Cloud sandboxes are
// switched on (managed-runner-sandbox-gate.ts sandboxClaimFields); absent means off. Both structs must decode it.
func TestSandboxEnabledDecodesOnClaimAndReclaim(t *testing.T) {
	for _, tc := range []struct {
		name string
		body string
		want bool
	}{{"on", `{"sandboxEnabled":true}`, true}, {"absent", `{}`, false}, {"false", `{"sandboxEnabled":false}`, false}} {
		var claimed ClaimedSession
		if err := json.Unmarshal([]byte(tc.body), &claimed); err != nil {
			t.Fatalf("%s: claim: %v", tc.name, err)
		}
		var reclaimed ReclaimSession
		if err := json.Unmarshal([]byte(tc.body), &reclaimed); err != nil {
			t.Fatalf("%s: reclaim: %v", tc.name, err)
		}
		if claimed.SandboxEnabled != tc.want || reclaimed.SandboxEnabled != tc.want {
			t.Errorf("%s: claim %v reclaim %v, want %v", tc.name, claimed.SandboxEnabled, reclaimed.SandboxEnabled, tc.want)
		}
	}
	out, err := json.Marshal(ClaimedSession{})
	if err != nil {
		t.Fatal(err)
	}
	var keys map[string]json.RawMessage
	_ = json.Unmarshal(out, &keys)
	if _, present := keys["sandboxEnabled"]; present {
		t.Errorf("an off claim must not carry the key: %s", out)
	}
}

func TestPreviewEnabledDecodesOnClaimAndReclaim(t *testing.T) {
	for _, tc := range []struct {
		name string
		body string
		want bool
	}{{"on", `{"previewEnabled":true}`, true}, {"absent", `{}`, false}, {"false", `{"previewEnabled":false}`, false}} {
		var claimed ClaimedSession
		if err := json.Unmarshal([]byte(tc.body), &claimed); err != nil {
			t.Fatalf("%s: claim: %v", tc.name, err)
		}
		var reclaimed ReclaimSession
		if err := json.Unmarshal([]byte(tc.body), &reclaimed); err != nil {
			t.Fatalf("%s: reclaim: %v", tc.name, err)
		}
		if claimed.PreviewEnabled != tc.want || reclaimed.PreviewEnabled != tc.want {
			t.Errorf("%s: claim %v reclaim %v, want %v", tc.name, claimed.PreviewEnabled, reclaimed.PreviewEnabled, tc.want)
		}
	}
	out, err := json.Marshal(ClaimedSession{})
	if err != nil {
		t.Fatal(err)
	}
	var keys map[string]json.RawMessage
	_ = json.Unmarshal(out, &keys)
	if _, present := keys["previewEnabled"]; present {
		t.Errorf("an off claim must not carry previewEnabled: %s", out)
	}
}

func TestServicesEnabledDecodesOnClaimAndReclaim(t *testing.T) {
	for _, tc := range []struct {
		name string
		body string
		want bool
	}{{"on", `{"servicesEnabled":true}`, true}, {"absent", `{}`, false}, {"false", `{"servicesEnabled":false}`, false}} {
		var claimed ClaimedSession
		if err := json.Unmarshal([]byte(tc.body), &claimed); err != nil {
			t.Fatalf("%s: claim: %v", tc.name, err)
		}
		var reclaimed ReclaimSession
		if err := json.Unmarshal([]byte(tc.body), &reclaimed); err != nil {
			t.Fatalf("%s: reclaim: %v", tc.name, err)
		}
		if claimed.ServicesEnabled != tc.want || reclaimed.ServicesEnabled != tc.want {
			t.Errorf("%s: claim %v reclaim %v, want %v", tc.name, claimed.ServicesEnabled, reclaimed.ServicesEnabled, tc.want)
		}
	}
	out, err := json.Marshal(ClaimedSession{})
	if err != nil {
		t.Fatal(err)
	}
	var keys map[string]json.RawMessage
	_ = json.Unmarshal(out, &keys)
	if _, present := keys["servicesEnabled"]; present {
		t.Errorf("an off claim must not carry servicesEnabled: %s", out)
	}
}
