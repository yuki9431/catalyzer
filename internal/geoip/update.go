package geoip

import (
	"bufio"
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"fmt"
	"io"
	"math/bits"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

// Source は国別CSV(start,end,country)と、その SHA-256 の取得元。
type Source struct {
	CSV, Checksum string
}

const releaseBase = "https://github.com/sapics/ip-location-db/releases/download/"

// 既定の取得元(ip-location-db の user-country。PDDL)。
var (
	DefaultSourceV4 = Source{CSV: releaseBase + "latest/user-country-ipv4.csv", Checksum: releaseBase + "checksum/user-country-ipv4.csv.sha256"}
	DefaultSourceV6 = Source{CSV: releaseBase + "latest/user-country-ipv6.csv", Checksum: releaseBase + "checksum/user-country-ipv6.csv.sha256"}
)

// maxChange は既存リストに対して許すアドレス数の変化率。超えたら取得元の異常とみなして書かない。
const maxChange = 0.1

// Update は country のレンジを取得して v4Path / v6Path に書き、件数を返す。
// 片方だけ新しくならないよう、両方の検証が済んでから置き換える。
func Update(client *http.Client, src4, src6 Source, country, v4Path, v6Path string) (n4, n6 int, err error) {
	if filepath.Clean(v4Path) == filepath.Clean(v6Path) {
		return 0, 0, fmt.Errorf("IPv4 と IPv6 の出力先が同じ: %s", v4Path)
	}
	v4, err := build(client, src4, country, v4Path, false)
	if err != nil {
		return 0, 0, fmt.Errorf("IPv4: %w", err)
	}
	v6, err := build(client, src6, country, v6Path, true)
	if err != nil {
		return 0, 0, fmt.Errorf("IPv6: %w", err)
	}
	tmp4, tmp6 := v4Path+".tmp", v6Path+".tmp"
	defer func() { _ = os.Remove(tmp4); _ = os.Remove(tmp6) }()
	if err := os.WriteFile(tmp4, formatRanges(v4, country), 0o644); err != nil {
		return 0, 0, err
	}
	if err := os.WriteFile(tmp6, formatRanges(v6, country), 0o644); err != nil {
		return 0, 0, err
	}
	if err := os.Rename(tmp4, v4Path); err != nil {
		return 0, 0, err
	}
	if err := os.Rename(tmp6, v6Path); err != nil {
		return 0, 0, err
	}
	return len(v4), len(v6), nil
}

func build(client *http.Client, src Source, country, path string, wantV6 bool) ([]ipRange, error) {
	body, err := fetchVerified(client, src)
	if err != nil {
		return nil, err
	}
	rs, err := extractCountry(bytes.NewReader(body), country, wantV6)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", src.CSV, err)
	}
	if _, serr := os.Stat(path); os.IsNotExist(serr) {
		return rs, nil // 初回は比べる相手が無い
	}
	old, err := loadRanges([]string{path}, wantV6)
	if err != nil {
		return nil, fmt.Errorf("既存リストの読み込み: %w", err)
	}
	if before, after := addrCount(old), addrCount(rs); after < before*(1-maxChange) || after > before*(1+maxChange) {
		return nil, fmt.Errorf("アドレス数の変化が大きすぎる(%+.1f%%)", (after/before-1)*100)
	}
	return rs, nil
}

// extractCountry は国別CSVから country のレンジを併合済みで返す。他国の行も含め、不正行はエラー。
func extractCountry(r io.Reader, country string, wantV6 bool) ([]ipRange, error) {
	var out []ipRange
	sc := bufio.NewScanner(r)
	lineNo := 0
	for sc.Scan() {
		lineNo++
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			continue
		}
		start, end, ok := parseLine(line)
		if !ok || strings.Count(line, ",") != 2 || start.Is4() == wantV6 || end.Is4() == wantV6 || end.Less(start) {
			return nil, fmt.Errorf("%d 行目を解釈できない: %q", lineNo, line)
		}
		if line[strings.LastIndexByte(line, ',')+1:] == country {
			out = append(out, ipRange{start: start, end: end})
		}
	}
	if err := sc.Err(); err != nil {
		return nil, err
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("%s のレンジが0件", country)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].start.Less(out[j].start) })
	return mergeRanges(out), nil
}

// addrCount はアドレス数の概算。浮動小数にしてから引くと小さいレンジが桁落ちで消えるので、128ビット整数で引く。
func addrCount(rs []ipRange) float64 {
	var n float64
	for _, r := range rs {
		s, e := r.start.As16(), r.end.As16()
		lo, borrow := bits.Sub64(binary.BigEndian.Uint64(e[8:]), binary.BigEndian.Uint64(s[8:]), 0)
		hi, _ := bits.Sub64(binary.BigEndian.Uint64(e[:8]), binary.BigEndian.Uint64(s[:8]), borrow)
		n += float64(hi)*(1<<64) + float64(lo) + 1
	}
	return n
}

func formatRanges(rs []ipRange, country string) []byte {
	var b bytes.Buffer
	for _, r := range rs {
		fmt.Fprintf(&b, "%s,%s,%s\n", r.start, r.end, country)
	}
	return b.Bytes()
}

// fetchVerified は CSV を取得し、配布元の SHA-256 と一致することを確かめる。
func fetchVerified(client *http.Client, src Source) ([]byte, error) {
	sum, err := fetch(client, src.Checksum)
	if err != nil {
		return nil, err
	}
	fields := strings.Fields(string(sum))
	if len(fields) == 0 {
		return nil, fmt.Errorf("チェックサムが空: %s", src.Checksum)
	}
	body, err := fetch(client, src.CSV)
	if err != nil {
		return nil, err
	}
	got := sha256.Sum256(body)
	if !strings.EqualFold(hex.EncodeToString(got[:]), fields[0]) {
		return nil, fmt.Errorf("チェックサムが一致しない: %s", src.CSV)
	}
	return body, nil
}

func fetch(client *http.Client, url string) ([]byte, error) {
	resp, err := client.Get(url)
	if err != nil {
		return nil, fmt.Errorf("取得失敗 %s: %w", url, err)
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("取得失敗 %s: %s", url, resp.Status)
	}
	b, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, fmt.Errorf("読み込み失敗 %s: %w", url, err)
	}
	return b, nil
}
