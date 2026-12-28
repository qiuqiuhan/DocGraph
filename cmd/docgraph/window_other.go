//go:build !windows

package main

import "log"

// 非 Windows 平台没有 WebView2，直接回退到系统浏览器。
func openWindow(title, url, dataPath string) bool { return false }

func fatal(format string, args ...any) { log.Fatalf(format, args...) }