// Test-only RSA keypair — never used outside vitest.
const TEST_PRIVATE_KEY =
  '-----BEGIN PRIVATE KEY-----\nMIIEvwIBADANBgkqhkiG9w0BAQEFAASCBKkwggSlAgEAAoIBAQDq6tM06mADt23O\n9uCHF/ROLVFv2dVQPx88tME/PW7MdvvvXXc2W8c9tY/AQe0q9buZN//9ry9awa3m\nJOfj27Gtp3u5gN3D4meK20apsJvaKVOk7oe3pe+J1KFXE2YidmU/ZYmEnw/SKOYX\n5DSliTE/Cdog3tGRuUmpz/en/hLyF+vSMn+CWd2hY8HZOUG1mEf/okDTuShWhqP6\nwDW6bpLFl8UJArjIHmzuMKtl7fpC7aSGZRDTNCJ2hVJElg0qDTZIHu/sdkWO0UX6\nXqrMAj9wuXD0qWP8TkMLuFfk8B7+pGji+BDIWma01z3rA9uk1ctJ7d9f1egO7Yau\nV7Dyn6HVAgMBAAECggEAALcqc99XlnNPZLO63PsK8mkCSD0bt2TjiZMLyqGyO5aM\neKyzc7cKD2tOLtCwBGoWHaa+ehslYZk0WEe1kT3rKgNFwU397KLYbj7NXtSVDYJx\npGHHdfhpO9MzAHUSND5PSSJ3kjjfFiSZiDx0F5iM1uI0np9d+EBnQX9T+rzUC99a\nyPxvYD8tkrdi0IqO15wwOq5IrjL0lY21pNCyX+wnWqsaPfFzmkoOP7qDPxIxSvOm\nIRhaJhHqMXz7CSxklPhzVjjljSKB1/cWW8PFtVKOadAu4euNdV5WYqPEcUh1kkmh\nDumjK+mlPwdHs2qObI39AliT9FWmk768xdN/PBodsQKBgQD6HR7HCbWpueM03awf\n4L/+DhTNoUAfhe6JvhebEmUnTsezXxDNoQNF9y4pe4K8on1+N49zbxaGbsL2q2hO\nhQ1hoPP1oH08AFHteZM+sNbUeBarC7DRceNarxZULnvkwWMg4KlUa1VhTxR+lUV4\nkHshliwvJZqwb7ahoX/0+kgDBQKBgQDwciZD2XK8ceIqad+6sZUGdVxAPSd10UVb\nHBzusRHQR0cXg5ZvN9m9kjm716A6R/kjSt+P7tIy2ccXMsKaCfTDnwkwlIsWyJ64\nAvCmYo9KEWJCOk+eaeItU5jLQ1YjNChVGeuwzWITJQ0o+4u/yEtITkexWOw6AAH3\ny1E4efn8kQKBgQDqATy+c/MnLOfKmmtkF98JTxtfmDJqS+B1twhW6csCD87/nz4V\nZUOuvijOXuReoJhQ8qKgGZs1g4OdTZl1fT6bzP7zHIiPDq2YRVriGImmmAR9W56/\nFpLkUVPOxv7bc6PPKuLCPPnQ5TADjp1Ew8iwD9Se98vWr25rorIY/eFKEQKBgQDH\nfJ08q5sit4WB1Oc2+ICApDwOW+5yNFbLeW6Tpjr2Rzy3SIg16+tt+XSG4SXhVLdh\nzYvf2a9xWvdvysBjlqEI79hrAsLG+1mbp2zLTng9ZmDUO5a1AnoRSws4kLxVZr+T\no3bE8BFPeu0JNHHEgsPa0H9wpysOD9WSJZBUP/bk0QKBgQCMMp36PAN7vQYZD2hZ\nK4ItyhBtHiNHhFtOKeW9ntWQuP+hEFfK9q6x0UNLmbX/iE7nvFsQrxoH/J67OL/f\nWGFGeUZEyfqOFTVyx3uaXYXCOFnpNc5lxieezYwXnRVrBPLzoXtYGfqU64Za+OBl\n3esoYGsHjH6YyhlKhH5SL8gGMA==\n-----END PRIVATE KEY-----\n';

const TEST_PUBLIC_KEY =
  '-----BEGIN PUBLIC KEY-----\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA6urTNOpgA7dtzvbghxf0\nTi1Rb9nVUD8fPLTBPz1uzHb77113NlvHPbWPwEHtKvW7mTf//a8vWsGt5iTn49ux\nrad7uYDdw+JnittGqbCb2ilTpO6Ht6XvidShVxNmInZlP2WJhJ8P0ijmF+Q0pYkx\nPwnaIN7RkblJqc/3p/4S8hfr0jJ/glndoWPB2TlBtZhH/6JA07koVoaj+sA1um6S\nxZfFCQK4yB5s7jCrZe36Qu2khmUQ0zQidoVSRJYNKg02SB7v7HZFjtFF+l6qzAI/\ncLlw9Klj/E5DC7hX5PAe/qRo4vgQyFpmtNc96wPbpNXLSe3fX9XoDu2Grlew8p+h\n1QIDAQAB\n-----END PUBLIC KEY-----\n';

// Integration suites read DATABASE_URL (and some REDIS_URL / S3_*) from
// packages/api/.env — the dev database. To keep dev data clean, point them
// at separate infrastructure instead: every TEST_<NAME> variable overrides
// the .env value, e.g.
//   TEST_DATABASE_URL=postgresql://…/alacak_takip_test TEST_REDIS_URL=redis://localhost:6379/1 \
//   REDIS_URL=redis://localhost:6379/1 pnpm --filter @alacak-takip/api test
// (create the database once and run `prisma migrate deploy` against it).
process.env['NODE_ENV'] ??= 'test';
process.env['DATABASE_URL'] ??= 'postgresql://test:test@localhost:5432/test';
process.env['REDIS_URL'] ??= 'redis://localhost:6379';
process.env['JWT_ACCESS_PRIVATE_KEY'] ??= TEST_PRIVATE_KEY;
process.env['JWT_ACCESS_PUBLIC_KEY'] ??= TEST_PUBLIC_KEY;
process.env['ENCRYPTION_KEY'] ??= Buffer.alloc(32, 7).toString('base64');
process.env['BLIND_INDEX_KEY'] ??= Buffer.alloc(32, 9).toString('base64');
process.env['CORS_ORIGIN'] ??= 'http://localhost:3001';
process.env['S3_ENDPOINT'] ??= 'http://localhost:9000';
process.env['S3_REGION'] ??= 'us-east-1';
process.env['S3_BUCKET'] ??= 'test-bucket';
process.env['S3_ACCESS_KEY'] ??= 'test-access-key';
process.env['S3_SECRET_KEY'] ??= 'test-secret-key';
process.env['S3_FORCE_PATH_STYLE'] ??= 'true';
// The production default is true (config/env.ts). The suite runs with it off
// so the hundreds of route tests exercise the business rules, not the
// confirmation step; password-confirmation.routes.test.ts switches it on
// (before importing the app) and covers every sensitive route with it.
process.env['CONFIRM_PASSWORD_FOR_SENSITIVE_ACTIONS'] ??= 'false';
