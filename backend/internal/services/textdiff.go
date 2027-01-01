package services

import (
	"fmt"
	"strings"
)

// diffOp is one edit operation of a line diff.
type diffOp struct {
	kind byte // ' ', '-', '+'
	line string
}

// lineDiff computes a shortest edit script between two line sequences with
// Myers' O(ND) algorithm, returning the edit script in order. It is used to
// render the catalog history as a unified (git-style) diff.
func lineDiff(a, b []string) []diffOp {
	n, m := len(a), len(b)
	max := n + m
	if max == 0 {
		return nil
	}
	offset := max
	v := make([]int, 2*max+1)
	for i := range v {
		v[i] = 0
	}
	trace := make([][]int, 0, max+1)
	for d := 0; d <= max; d++ {
		snapshot := make([]int, len(v))
		copy(snapshot, v)
		trace = append(trace, snapshot)
		for k := -d; k <= d; k += 2 {
			var x int
			if k == -d || (k != d && v[offset+k-1] < v[offset+k+1]) {
				x = v[offset+k+1]
			} else {
				x = v[offset+k-1] + 1
			}
			y := x - k
			for x < n && y < m && a[x] == b[y] {
				x++
				y++
			}
			v[offset+k] = x
			if x >= n && y >= m {
				return backtrackDiff(a, b, trace, offset, d)
			}
		}
	}
	return nil
}

func backtrackDiff(a, b []string, trace [][]int, offset, d int) []diffOp {
	var ops []diffOp
	x, y := len(a), len(b)
	for back := d; back >= 0; back-- {
		prev := trace[back]
		k := x - y
		var prevK int
		if k == -back || (k != back && prev[offset+k-1] < prev[offset+k+1]) {
			prevK = k + 1
		} else {
			prevK = k - 1
		}
		prevX := prev[offset+prevK]
		prevY := prevX - prevK
		for x > prevX && y > prevY {
			ops = append(ops, diffOp{' ', a[x-1]})
			x--
			y--
		}
		if back > 0 {
			if x == prevX {
				ops = append(ops, diffOp{'+', b[y-1]})
				y--
			} else {
				ops = append(ops, diffOp{'-', a[x-1]})
				x--
			}
		}
	}
	for i, j := 0, len(ops)-1; i < j; i, j = i+1, j-1 {
		ops[i], ops[j] = ops[j], ops[i]
	}
	return ops
}

// UnifiedDiff renders a git-style unified diff between oldText and newText for
// files oldName/newName, with three lines of context. Returns "" when the two
// texts are equal.
func UnifiedDiff(oldName, newName, oldText, newText string) string {
	a := splitLines(oldText)
	b := splitLines(newText)
	ops := lineDiff(a, b)
	if len(ops) == 0 {
		return ""
	}
	changed := false
	for _, op := range ops {
		if op.kind != ' ' {
			changed = true
			break
		}
	}
	if !changed {
		return ""
	}

	const context = 3
	// Locate hunk boundaries on the operation list.
	type hunk struct{ start, end int } // [start, end) in ops
	var hunks []hunk
	first := -1
	for i, op := range ops {
		if op.kind == ' ' {
			continue
		}
		start := i - context
		if start < 0 {
			start = 0
		}
		end := i + context + 1
		if end > len(ops) {
			end = len(ops)
		}
		if first < 0 {
			first = start
			hunks = append(hunks, hunk{start, end})
			continue
		}
		last := &hunks[len(hunks)-1]
		if start <= last.end {
			if end > last.end {
				last.end = end
			}
		} else {
			hunks = append(hunks, hunk{start, end})
		}
	}
	_ = first

	var out strings.Builder
	fmt.Fprintf(&out, "--- a/%s\n+++ b/%s\n", oldName, newName)
	// Precompute line numbers at each op index.
	oldLine := make([]int, len(ops)+1)
	newLine := make([]int, len(ops)+1)
	ol, nl := 1, 1
	for i, op := range ops {
		oldLine[i] = ol
		newLine[i] = nl
		switch op.kind {
		case ' ':
			ol++
			nl++
		case '-':
			ol++
		case '+':
			nl++
		}
	}
	oldLine[len(ops)] = ol
	newLine[len(ops)] = nl
	for _, h := range hunks {
		oldStart, newStart := oldLine[h.start], newLine[h.start]
		oldCount, newCount := 0, 0
		for _, op := range ops[h.start:h.end] {
			if op.kind != '+' {
				oldCount++
			}
			if op.kind != '-' {
				newCount++
			}
		}
		fmt.Fprintf(&out, "@@ -%d,%d +%d,%d @@\n", oldStart, oldCount, newStart, newCount)
		for _, op := range ops[h.start:h.end] {
			out.WriteByte(op.kind)
			out.WriteString(op.line)
			out.WriteByte('\n')
		}
	}
	return out.String()
}

func splitLines(s string) []string {
	if s == "" {
		return nil
	}
	lines := strings.Split(s, "\n")
	if len(lines) > 0 && lines[len(lines)-1] == "" {
		lines = lines[:len(lines)-1]
	}
	return lines
}
