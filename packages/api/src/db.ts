import { PrismaClient } from '@prisma/client';

// Single shared client per process — Prisma pools connections internally.
export const prisma = new PrismaClient();
