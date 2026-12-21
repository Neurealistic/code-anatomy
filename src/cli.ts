#!/usr/bin/env node
import { analyze } from "./index.js";

const target = process.argv[2] ?? process.cwd();
const result = analyze(target);
console.log(result.summary);
