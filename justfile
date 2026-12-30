# Developer shortcuts. Run `just` to list recipes; module recipes are `just <module>::<recipe>`.
set shell := ["sh", "-eu", "-c"]

mod apple "crates/apple/justfile"

# Show available commands and their descriptions; running `just` is safe.
[default]
help:
    @just --list
