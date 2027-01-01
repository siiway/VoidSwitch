package services

import (
	"testing"
)

func TestDecodeBase64FileData(t *testing.T) {
	cases := []struct {
		in       string
		wantMime string
		wantData string
		wantErr  bool
	}{
		{"data:image/png;base64,aGVsbG8=", "image/png", "aGVsbG8=", false},
		{"data:application/pdf;base64,AAAA", "application/pdf", "AAAA", false},
		{"aGVsbG8=", "", "aGVsbG8=", false},
		{"data:image/jpeg;base64", "", "", true},
	}
	for _, tc := range cases {
		mime, data, err := decodeBase64FileData(tc.in)
		if tc.wantErr {
			if err == nil {
				t.Fatalf("%q: expected error", tc.in)
			}
			continue
		}
		if err != nil || mime != tc.wantMime || data != tc.wantData {
			t.Fatalf("%q = (%q,%q,%v), want (%q,%q,nil)", tc.in, mime, data, err, tc.wantMime, tc.wantData)
		}
	}
}
