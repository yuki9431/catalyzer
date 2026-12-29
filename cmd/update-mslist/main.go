package main

import (
	"fmt"
	"log"
	"os"
	"time"

	"github.com/yuki9431/catalyzer/internal/mslist"
	"github.com/yuki9431/catalyzer/internal/nationalstats"
	"github.com/yuki9431/catalyzer/internal/scraper"
)

func main() {
	username := os.Getenv("USERNAME")
	password := os.Getenv("PASSWORD")

	if username == "" || password == "" {
		log.Fatal("USERNAME and PASSWORD are required")
	}

	outputPath := "data/ms_list.json"
	if len(os.Args) > 1 {
		outputPath = os.Args[1]
	}
	statsPath := "data/national_ms_stats.json"
	if len(os.Args) > 2 {
		statsPath = os.Args[2]
	}
	historyPath := "data/national_ms_history.jsonl"
	if len(os.Args) > 3 {
		historyPath = os.Args[3]
	}

	existing, err := mslist.LoadMSList(outputPath)
	if err != nil {
		log.Printf("No existing MS list found, starting fresh: %v", err)
	}

	log.Println("Scraping MS used rate ranking...")
	scraped, stats, err := scraper.ScrapeMSUsedRate(username, password)
	if err != nil {
		log.Fatalf("Failed to scrape MS used rate ranking: %v", err)
	}

	if len(scraped) == 0 {
		log.Fatal("No MS data found")
	}

	merged := mslist.MergeMSList(scraped, existing)

	if err := mslist.SaveMSList(merged, outputPath); err != nil {
		log.Fatalf("Failed to save MS list: %v", err)
	}

	fmt.Printf("Saved %d MS entries (%d scraped + %d kept from existing) to %s\n",
		len(merged), len(scraped), len(merged)-len(scraped), outputPath)

	// 全国統計が0件なら既存ファイルを上書きしない（抽出失敗で全消しするのを避ける）
	if len(stats) == 0 {
		log.Printf("[WARN] No national stats found, keeping existing %s", statsPath)
		return
	}
	if err := nationalstats.Save(stats, statsPath); err != nil {
		log.Fatalf("Failed to save national MS stats: %v", err)
	}
	fmt.Printf("Saved %d national MS stats to %s\n", len(stats), statsPath)

	today := time.Now().In(time.FixedZone("JST", 9*60*60)).Format(time.DateOnly)
	if err := nationalstats.AppendHistory(historyPath, today, stats); err != nil {
		log.Fatalf("Failed to append national MS history: %v", err)
	}
}
