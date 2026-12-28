package job

import (
	"sync/atomic"
	"testing"
	"time"
)

// Stop 到点必须返回，不能等缓冲里的任务一个个跑完 —— 否则用户会看到窗口关不掉。
func TestStopDoesNotWaitForBufferedTasks(t *testing.T) {
	var ran int32
	started := make(chan struct{}, 1)
	q := New(1, 8, func(Task) {
		select {
		case started <- struct{}{}:
		default:
		}
		atomic.AddInt32(&ran, 1)
		time.Sleep(800 * time.Millisecond)
	})

	for i := 0; i < 5; i++ {
		if !q.Submit(Task{JobID: int64(i + 1)}) {
			t.Fatalf("第 %d 个任务入队失败", i+1)
		}
	}
	// 等 worker 真正在跑第一个任务，避免测到「还没开始就停了」
	select {
	case <-started:
	case <-time.After(2 * time.Second):
		t.Fatal("worker 没有开始执行任务")
	}

	begin := time.Now()
	finished := q.Stop(300 * time.Millisecond)
	elapsed := time.Since(begin)

	if finished {
		t.Fatalf("5 个任务各 800ms，300ms 内不该退完")
	}
	if elapsed > 2*time.Second {
		t.Fatalf("Stop 用了 %s，远超给定的超时", elapsed)
	}
}

// 队列关闭后不再接收新任务，避免「进程正在退出」时又塞进来一个任务。
func TestSubmitAfterStop(t *testing.T) {
	q := New(1, 1, func(Task) {})
	q.Stop(0)
	if q.Submit(Task{JobID: 1}) {
		t.Fatal("关闭后 Submit 应返回 false")
	}
	if !q.Closed() {
		t.Fatal("Closed 应为 true")
	}
}