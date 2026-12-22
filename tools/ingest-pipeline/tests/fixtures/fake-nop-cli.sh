#!/bin/sh
# Fake Office conversion engine for the office-engine adapter tests.
#
# Behavior is selected by FAKE_MODE so one fixture covers every contract case; it
# never invokes nop-cli, Java or the network. The output file comes from the `-o`
# argument the adapter builds, and the media dir is only created by ok-docx.
#
# Modes: ok-docx | ok-pptx | ok-xlsx-md | ok-xlsx-shtml | empty | whitespace |
#        garbage | fail | hang | hang-term | hang-survivor | oversize |
#        bad-version | no-version | argv-log | no-output | self-kill |
#        refs | dangling | engine-extra | no-refs | ref-style | html-img |
#        engine-bad-extension
#
# refs writes two resolvable image refs plus refs inside a fenced block and an
# inline code span (which the converter must ignore); dangling writes a ref with
# no media file; engine-extra writes media/c.png; ref-style uses the reference
# form; html-img writes an <img> tag; engine-bad-extension writes media/x.exe.
#
# hang / hang-term / hang-survivor start a grandchild and write its pid to
# $FAKE_GRANDCHILD_PIDFILE. hang-term makes both the shell and the grandchild
# ignore SIGTERM; hang-survivor lets the shell die on SIGTERM while a grandchild
# that ignores SIGTERM and holds no stdio survives it - only SIGKILL removes it.
# argv-log writes {"argv": [...], "cwd": "..."} to $FAKE_ARGV_FILE.

mode="${FAKE_MODE:-ok-docx}"

if [ "$1" = "--version" ]; then
  case "$mode" in
    bad-version) echo "fake-nop-cli 1.0" ;;
    no-version) : ;;
    *) echo "fake-nop-cli 2.0" ;;
  esac
  exit 0
fi

# output path: the value after -o
out=""
prev=""
for arg in "$@"; do
  if [ "$prev" = "-o" ]; then out="$arg"; fi
  prev="$arg"
done
[ -n "$out" ] || out="out.md"

case "$mode" in
  ok-docx)
    printf '# docx body\n\nconverted docx\n' > "$out"
    mkdir -p media
    printf 'second asset\n' > media/b.txt
    printf 'first asset\n' > media/a.txt
    ;;
  ok-pptx)
    printf '# pptx body\n\nconverted pptx\n' > "$out"
    ;;
  ok-xlsx-md)
    printf '# xlsx body\n\nconverted xlsx markdown\n' > "$out"
    ;;
  ok-xlsx-shtml)
    printf '<html><body><table><tr><td>sheet</td></tr></table></body></html>\n' > "$out"
    ;;
  refs)
    cat > "$out" <<'EOF'
# refs body

![a](media/a.png)

![b](<media/b.png>)

```
![ignored](media/ignored.png)
```

inline `![also-ignored](media/ignored2.png)` code
EOF
    mkdir -p media
    printf 'engine-a\n' > media/a.png
    printf 'engine-b\n' > media/b.png
    ;;
  dangling)
    printf '# dangling body\n\n![missing](media/missing.png)\n' > "$out"
    ;;
  engine-extra)
    printf '# extra body\n\n![c](media/c.png)\n' > "$out"
    mkdir -p media
    printf 'engine-c\n' > media/c.png
    ;;
  no-refs)
    printf '# plain body\n\nno images here\n' > "$out"
    ;;
  ref-style)
    printf '# reference style\n\n![a][id]\n\n[id]: media/a.png\n' > "$out"
    ;;
  html-img)
    printf '# html body\n\n<img src="media/a.png">\n' > "$out"
    ;;
  engine-bad-extension)
    printf '# bad extension\n\n![x](media/x.exe)\n' > "$out"
    mkdir -p media
    printf 'not an image\n' > media/x.exe
    ;;
  empty)
    : > "$out"
    ;;
  no-output)
    :
    ;;
  whitespace)
    printf '  \n\t\n' > "$out"
    ;;
  garbage)
    printf 'garbage that is not markdown\n' > "$out"
    ;;
  fail)
    printf 'fake engine: conversion failed\n' >&2
    exit 1
    ;;
  self-kill)
    kill -TERM $$
    ;;
  hang|hang-term|hang-survivor)
    if [ "$mode" = "hang-term" ]; then trap '' TERM; fi
    if [ "$mode" = "hang" ]; then
      sleep 300 &
    else
      # explicit wrapper: ignored SIGTERM survives exec, unlike a shell trap
      sh -c 'trap "" TERM; exec sleep 300' >/dev/null 2>&1 &
    fi
    grandchild=$!
    if [ -n "${FAKE_GRANDCHILD_PIDFILE:-}" ]; then
      printf '%s\n' "$grandchild" > "$FAKE_GRANDCHILD_PIDFILE"
    fi
    if [ "$mode" = "hang-survivor" ]; then
      sleep 300
    else
      while :; do sleep 1; done
    fi
    ;;
  oversize)
    i=0
    while [ "$i" -lt 1024 ]; do
      printf 'xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'
      i=$((i + 1))
    done > "$out"
    ;;
  argv-log)
    if [ -n "${FAKE_ARGV_FILE:-}" ]; then
      {
        printf '{"argv":['
        sep=''
        for arg in "$@"; do
          printf '%s"%s"' "$sep" "$arg"
          sep=','
        done
        printf '],"cwd":"%s"}\n' "$(pwd -P)"
      } > "$FAKE_ARGV_FILE"
    fi
    printf 'argv logged\n' > "$out"
    ;;
  *)
    printf 'fake engine: unknown FAKE_MODE %s\n' "$mode" >&2
    exit 2
    ;;
esac

exit 0
