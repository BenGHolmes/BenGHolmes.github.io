---
title: Beacon
dates: 2026 – present
sortDate: 2026-12-04
summary: Building my own avalanche transceiver from scratch, starting with Rust firmware on a Raspberry Pi Pico that transmits on the 457 kHz avalanche beacon frequency.
status: in progress
tags: [Rust, embedded, RF]
repo: https://github.com/BenGHolmes/Beacon
---

Avalanche transceivers (beacons) are what backcountry skiers wear so they can be found if they're
buried. Every beacon transmits short pulses on the same frequency, 457 kHz, and switches to receive
mode to search for a buried partner. I want to understand how they work, so I'm building one.

## So far: transmitting

The first step is producing the carrier. The firmware is written in Rust (`no_std`, on the
`rp-pico` board support crate) for the RP2040 on a Raspberry Pi Pico.

The RP2040's PWM peripheral can output a square wave, but its frequency is the system clock
divided by an integer, so the system clock has to be chosen to land near 457 kHz:

- The 12 MHz crystal is divided by 2, multiplied by 147 in the PLL (882 MHz), then divided by 5
  and by 2, giving an 88.2 MHz system clock.
- A PWM period of 193 counts then gives 456,994.8 Hz, about 5 Hz from 457 kHz.

The carrier is keyed on for 100 ms and off for 900 ms, the pulse pattern of a beacon in transmit
mode. The output goes to both the on-board LED and a GPIO pin, so it can be checked on a scope.

A watchdog resets the chip if the main loop ever stops running, so a firmware hang can't leave the
transmitter stuck on.

## Next

- An antenna and driver stage, so the carrier actually radiates.
- Receive: picking up another beacon's signal and estimating distance and direction.
