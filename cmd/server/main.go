package main

import (
	"log"

	"github.com/yuki9431/catalyzer/internal/server"
	"github.com/yuki9431/catalyzer/internal/session"
)

func main() {
	// 不正な鍵のまま起動するとセッション保持だけが黙って止まるので、新しいリビジョンに切り替えさせない(#597)
	if err := session.CheckKey(); err != nil {
		log.Fatalf("[ERROR] %v", err)
	}
	server.StartServer()
}
