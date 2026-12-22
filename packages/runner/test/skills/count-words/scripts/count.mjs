#!/usr/bin/env node
import { readFileSync } from "node:fs";
import process from "node:process";

const words = readFileSync(process.argv[2] ?? "", "utf8").split(/\s+/).filter((word) => word !== "");
process.stdout.write(`${String(words.length)}\n`);
