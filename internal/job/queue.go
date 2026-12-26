package job

import "sync"

// Task 是一个待执行的后台任务。
type Task struct {
	JobID      int64
	DocumentID int64
	Type       string
}

// Queue 是固定 worker 数量的进程内队列。
type Queue struct {
	ch      chan Task
	wg      sync.WaitGroup
	mu      sync.Mutex
	closed  bool
	handler func(Task)
}

func New(workers, buffer int, handler func(Task)) *Queue {
	q := &Queue{ch: make(chan Task, buffer), handler: handler}
	q.wg.Add(workers)
	for i := 0; i < workers; i++ {
		go func() {
			defer q.wg.Done()
			for t := range q.ch {
				q.handler(t)
			}
		}()
	}
	return q
}

// Submit 非阻塞入队，队列满返回 false（调用方需把任务标记为失败）。
func (q *Queue) Submit(t Task) bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.closed {
		return false
	}
	select {
	case q.ch <- t:
		return true
	default:
		return false
	}
}

func (q *Queue) Stop() {
	q.mu.Lock()
	if !q.closed {
		q.closed = true
		close(q.ch)
	}
	q.mu.Unlock()
	q.wg.Wait()
}