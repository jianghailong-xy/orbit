package main

import (
	"fmt"
	"net"
	"time"
)

// Server writes "exit" then closes with unread client data in its receive buffer (an RST).
// Client reads only after the RST has arrived: does it still get "exit"?
func main() {
	ln, _ := net.Listen("tcp", "127.0.0.1:0")
	go func() {
		c, _ := ln.Accept()
		time.Sleep(100 * time.Millisecond) // client's bytes are queued, unread
		c.Write([]byte("exit"))
		c.Close()
	}()
	c, _ := net.Dial("tcp", ln.Addr().String())
	c.Write([]byte("stdin-eof"))
	time.Sleep(500 * time.Millisecond)
	b := make([]byte, 16)
	n, err := c.Read(b)
	fmt.Printf("read %q err %v\n", b[:n], err)
}
