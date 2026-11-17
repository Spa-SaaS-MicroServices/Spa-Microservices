import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { databaseOptions } from './config';

// CLI only (db:show/db:migrate/db:revert). Runtime tạo DataSource riêng bằng databaseOptions('runtime').
export default new DataSource(databaseOptions('migration'));
