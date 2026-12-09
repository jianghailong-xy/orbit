package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestATestBuildsReleaseOriginServesTheManifestInPlaceOfTheControlPlane(t *testing.T) {
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/dl/version.json" {
			http.NotFound(w, r)
			return
		}
		_, _ = w.Write([]byte(`{"version":"9.9.9"}`))
	}))
	defer origin.Close()
	controlPlane := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Errorf("the control plane's /dl was read: %s", r.URL.Path)
		http.NotFound(w, r)
	}))
	defer controlPlane.Close()

	defer func(prev string) { releaseOrigin = prev }(releaseOrigin)
	releaseOrigin = origin.URL + "/"
	m, err := fetchManifest(context.Background(), controlPlane.URL, "")
	if err != nil || m.Version != "9.9.9" {
		t.Fatalf("fetchManifest = %+v, %v; want the origin's 9.9.9", m, err)
	}
	if got := releaseBase(controlPlane.URL); got != origin.URL {
		t.Fatalf("releaseBase = %s, want %s", got, origin.URL)
	}
	releaseOrigin = ""
	if got := releaseBase(controlPlane.URL); got != controlPlane.URL {
		t.Fatalf("releaseBase with no origin = %s, want the control plane", got)
	}
}
