CREATE TABLE IF NOT EXISTS users (
  id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  email VARCHAR(254) COLLATE utf8mb4_0900_bin NOT NULL UNIQUE,
  password VARCHAR(161) CHARACTER SET ascii NOT NULL,
  role VARCHAR(8) CHARACTER SET ascii NOT NULL,
  note VARCHAR(300) NOT NULL DEFAULT '',
  created_at CHAR(24) CHARACTER SET ascii NOT NULL,
  last_used_at CHAR(24) CHARACTER SET ascii,
  balance BIGINT NOT NULL DEFAULT 0,
  used_tokens BIGINT NOT NULL DEFAULT 0
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS sessions (
  digest CHAR(64) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  user_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  expires BIGINT NOT NULL,
  INDEX sessions_expires (expires),
  FOREIGN KEY (user_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ledger (
  seq BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
  user_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  kind VARCHAR(12) CHARACTER SET ascii NOT NULL,
  status VARCHAR(16) CHARACTER SET ascii NOT NULL,
  delta BIGINT NOT NULL DEFAULT 0,
  input_tokens INT, output_tokens INT, cached_tokens INT,
  model TEXT, note VARCHAR(300),
  actor CHAR(36) CHARACTER SET ascii COLLATE ascii_bin,
  created_at CHAR(24) CHARACTER SET ascii NOT NULL,
  INDEX ledger_user_time (user_id, created_at DESC, seq DESC),
  INDEX ledger_user_status (user_id, status),
  FOREIGN KEY (user_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS feedback (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  message VARCHAR(2000) NOT NULL,
  created_at CHAR(24) CHARACTER SET ascii NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
