#!/usr/bin/env node

import { quickbooksClient } from "./clients/quickbooks-client.js";

const main = async () => {
  await quickbooksClient.authenticate();
  console.log("QuickBooks authentication complete.");
};

main().catch((error) => {
  console.error("Authentication failed:", error);
  process.exit(1);
});