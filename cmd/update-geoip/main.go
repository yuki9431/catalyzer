package main

import (
	"flag"
	"fmt"
	"log"
	"net/http"
	"time"

	"github.com/yuki9431/catalyzer/internal/geoip"
)

func main() {
	v4Path := flag.String("v4", "data/jp_ipv4.csv", "IPv4 出力先")
	v6Path := flag.String("v6", "data/jp_ipv6.csv", "IPv6 出力先")
	flag.Parse()
	c4, c6, err := geoip.Update(&http.Client{Timeout: 2 * time.Minute}, geoip.DefaultSourceV4, geoip.DefaultSourceV6, "JP", *v4Path, *v6Path)
	if err != nil {
		log.Fatal(err)
	}
	// 標準出力は update-geoip.yml が PR 本文に使う
	fmt.Printf("- IPv4: %s\n- IPv6: %s\n", c4, c6)
}
