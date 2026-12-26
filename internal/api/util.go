package api

import "os"

func pidOf() int { return os.Getpid() }
