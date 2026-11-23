import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { databaseOptions } from './config';

export default new DataSource(databaseOptions('migration'));
