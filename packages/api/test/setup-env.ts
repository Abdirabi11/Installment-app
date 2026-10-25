
const TEST_PRIVATE_KEY =
  '-----BEGIN PRIVATE KEY-----\nMIIEvwIBADANBgkqhkiG9w0BAQEFAASCBKkwggSlAgEAAoIBAQDq6tM06mADt23O\n9uCHF/ROLVFv2dVQPx88tME/PW7MdvvvXXc2W8c9tY/AQe0q9buZN

const TEST_PUBLIC_KEY =
  '-----BEGIN PUBLIC KEY-----\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA6urTNOpgA7dtzvbghxf0\nTi1Rb9nVUD8fPLTBPz1uzHb77113NlvHPbWPwEHtKvW7mTf








process.env['NODE_ENV'] ??= 'test';
process.env['DATABASE_URL'] ??= 'postgresql:
process.env['REDIS_URL'] ??= 'redis:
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
