---
title: WikiGame Bot
dates: 2018, 2021
sortDate: 2021-04-04
summary: A bot for The Wiki Game that searches the whole Wikipedia link graph for shortest paths and follows them live, scoring over 10x the top human player.
status: done
tags: [Go, Python, graphs, concurrency]
repo: https://github.com/BenGHolmes/WikiGameBot
---

[The Wiki Game](https://www.thewikigame.com) is a race between Wikipedia pages: everyone gets the
same start and goal page and has two minutes to get from one to the other using only links. You
score for each time you reach the goal, so finding a path quickly is everything.

## The link graph

A Python script reads a public dump of every link between English Wikipedia pages (March 2018) and
builds two lookup tables: page ID to title, and page ID to the list of pages it links to.

## Finding and following paths

The bot logs in, gets the current round's start and goal pages, and runs two workers in parallel:

- **Path finder:** a breadth-first search from the start page through the link graph. Every time it
  reaches the goal it sends the path down a Go channel, so shortest paths keep arriving while the
  search continues.
- **Player:** takes paths off the channel and follows them by "clicking" each link through the
  game's API, as fast as the server will accept them, until the round ends.

Finding dozens of paths per second, it scored over 10x the top human player.

## Two versions

The first version (2018) stored the graph in SQL and drove a real browser with Selenium. It worked,
but slowly: it had to wait for each page to load before clicking. The 2021 rewrite in Go keeps the
graph in memory, talks to the game's API directly, and runs the search and the playing at the same
time.
