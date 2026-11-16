import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { databaseOptions } from './config';

// CLI only. Runtime creates its own DataSource with databaseOptions('runtime').
export default new DataSource(databaseOptions('migration'));
