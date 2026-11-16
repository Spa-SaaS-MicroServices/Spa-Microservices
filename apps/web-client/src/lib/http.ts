import { session } from './auth';
// Shared fetch entry point for all feature adapters. Handles one refresh/retry.
export const http = session.request;
