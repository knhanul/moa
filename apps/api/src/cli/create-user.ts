import readline from 'node:readline';
import { createPool, withTransaction } from '../db/pool.js';
import { runMigrations } from '../db/migrate.js';
import { hashPassword } from '../security/crypto.js';

function promptHidden(question: string): Promise<string> {
  return new Promise((resolve) => {
    const stdin = process.stdin;
    const stdout = process.stdout;

    if (!stdin.isTTY) {
      // Non-TTY fallback: handled via line reader in main
      resolve('');
      return;
    }

    stdout.write(question);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');

    let value = '';
    const onData = (ch: string) => {
      if (ch === '\u0003') {
        stdout.write('\n');
        process.exit(130);
      }
      if (ch === '\r' || ch === '\n') {
        stdin.setRawMode(false);
        stdin.pause();
        stdin.removeListener('data', onData);
        stdout.write('\n');
        resolve(value);
        return;
      }
      if (ch === '\u007f' || ch === '\b') {
        if (value.length > 0) value = value.slice(0, -1);
        return;
      }
      value += ch;
    };
    stdin.on('data', onData);
  });
}

async function readNonTtyLines(): Promise<string[]> {
  return new Promise((resolve) => {
    const lines: string[] = [];
    const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
    rl.on('line', (line) => lines.push(line));
    rl.on('close', () => resolve(lines));
  });
}

function promptVisible(question: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (ans) => {
      rl.close();
      resolve(ans.trim());
    });
  });
}

async function main() {
  // Never accept passwords as CLI arguments
  for (const arg of process.argv.slice(2)) {
    if (arg.startsWith('--password') || arg === '-p') {
      console.error('오류: 보안을 위해 비밀번호는 명령 인자로 전달할 수 없습니다. 대화형 입력 또는 표준 입력을 사용하세요.');
      process.exit(1);
    }
  }

  let username = '';
  let displayName = '';
  let password = '';
  let passwordConfirm = '';

  if (process.stdin.isTTY) {
    console.log('=== 누니 모아 2.0 최초 사용자 생성 ===');
    username = await promptVisible('사용자 아이디 (영문/숫자/._-, 2~32자): ');
    displayName = await promptVisible('표시 이름 (선택, Enter로 건너뜀): ');
    password = await promptHidden('비밀번호 (8자 이상): ');
    passwordConfirm = await promptHidden('비밀번호 확인: ');
  } else {
    const lines = await readNonTtyLines();
    username = (lines[0] ?? '').trim();
    displayName = (lines[1] ?? '').trim();
    password = lines[2] ?? '';
    passwordConfirm = lines[3] ?? password;
  }

  if (!/^[a-zA-Z0-9._-]{2,32}$/.test(username)) {
    console.error('오류: 아이디는 영문, 숫자, ., _, - 조합 2~32자여야 합니다.');
    process.exit(1);
  }
  if (password.length < 8) {
    console.error('오류: 비밀번호는 8자 이상이어야 합니다.');
    process.exit(1);
  }
  if (password !== passwordConfirm) {
    console.error('오류: 비밀번호가 일치하지 않습니다.');
    process.exit(1);
  }

  const pool = createPool();
  try {
    await runMigrations(pool);
    const passwordHash = await hashPassword(password);
    const existingCount = await pool.query<{ count: string }>('SELECT count(*)::text AS count FROM users');
    const role = Number(existingCount.rows[0]?.count ?? '0') === 0 ? 'admin' : 'user';

    const user = await withTransaction(pool, async (client) => {
      const res = await client.query<{ id: string; username: string; role: string }>(
        `INSERT INTO users (username, display_name, password_hash, role, auth_provider)
         VALUES ($1, $2, $3, $4, 'local')
         RETURNING id, username, role`,
        [username, displayName || null, passwordHash, role],
      );
      const row = res.rows[0]!;
      await client.query(`INSERT INTO user_settings (user_id) VALUES ($1)`, [row.id]);
      return row;
    });

    console.log(`사용자가 생성되었습니다: ${user.username} (역할: ${user.role}, ID: ${user.id})`);
  } catch (err: unknown) {
    const pgErr = err as { code?: string };
    if (pgErr?.code === '23505') {
      console.error('오류: 이미 존재하는 아이디입니다.');
    } else {
      console.error('사용자 생성 실패:', err instanceof Error ? err.message : String(err));
    }
    process.exit(1);
  } finally {
    await pool.end();
  }
}

main();
