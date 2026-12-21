#!/usr/bin/env node
import { analyze } from "./index";

const target = process.argv[2] ?? process.cwd();
console.log(analyze(target).summary);
