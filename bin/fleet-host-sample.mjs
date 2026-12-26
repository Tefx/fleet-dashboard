#!/usr/bin/env node
import { captureHostReading } from '../src/collectors/host-sys.mjs';

// Fixed, read-only Rex action target. One JSON value per invocation.
process.stdout.write(JSON.stringify(await captureHostReading()) + '\n');
