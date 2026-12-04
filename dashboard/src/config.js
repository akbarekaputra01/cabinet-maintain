import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const DASHBOARD_ROOT = path.resolve(__dirname, '..');
export const REPO_ROOT = path.resolve(DASHBOARD_ROOT, '..');

function loadDotEnv(envPath) {
  if (!fs.existsSync(envPath)) {
    return;
  }

  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) {
      continue;
    }
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) {
      continue;
    }
    const key = line.slice(0, eqIdx).trim();
    let value = line.slice(eqIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!process.env[key]) {
      process.env[key] = value;
    }
  }
}

function readCppStringConst(fileContent, name) {
  const regex = new RegExp(`${name}\\s*\\[\\]\\s*=\\s*"([^"]*)"`);
  const match = fileContent.match(regex);
  return match ? match[1] : '';
}

function readCppAllowedUids(fileContent) {
  const blockMatch = fileContent.match(/ALLOWED_UIDS\s*\[\]\s*=\s*\{([\s\S]*?)\};/);
  if (!blockMatch) {
    return [];
  }
  const uids = [];
  const itemRegex = /"([^"]+)"/g;
  let match;
  while ((match = itemRegex.exec(blockMatch[1])) !== null) {
    if (match[1] !== 'REPLACE_WITH_CARD_UID') {
      uids.push(match[1].toUpperCase());
    }
  }
  return uids;
}

function readFirmwareSecretsFallback() {
  const secretsPath = path.join(REPO_ROOT, 'include', 'secrets.h');
  if (!fs.existsSync(secretsPath)) {
    return { username: '', password: '', allowedUids: [] };
  }
  const content = fs.readFileSync(secretsPath, 'utf8');
  return {
    username: readCppStringConst(content, 'MQTT_USERNAME'),
    password: readCppStringConst(content, 'MQTT_PASSWORD'),
    allowedUids: readCppAllowedUids(content),
  };
}

function readEmqxCaCert() {
  const caPath = path.join(REPO_ROOT, 'include', 'emqxsl_ca.h');
  if (!fs.existsSync(caPath)) {
    return undefined;
  }
  const content = fs.readFileSync(caPath, 'utf8');
  const match = content.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/);
  return match ? match[0] : undefined;
}

export function loadConfig() {
  loadDotEnv(path.join(DASHBOARD_ROOT, '.env'));
  const fwSecrets = readFirmwareSecretsFallback();

  const port = Number(process.env.PORT || 3000);
  const mqttHost = process.env.MQTT_HOST || 'm31f76cc.ala.asia-southeast1.emqxsl.com';
  const mqttPort = Number(process.env.MQTT_PORT || 8883);
  const mqttTopic = process.env.MQTT_TOPIC || 'cabtain/#';
  const mqttUsername = process.env.MQTT_USERNAME || fwSecrets.username;
  const mqttPassword = process.env.MQTT_PASSWORD || fwSecrets.password;

  const rawDbPath = process.env.DB_PATH || './data/cabtain.db';
  const dbPath = path.isAbsolute(rawDbPath)
    ? rawDbPath
    : path.resolve(DASHBOARD_ROOT, rawDbPath);

  return {
    port,
    dbPath,
    defaultCabinetId: process.env.DEFAULT_CABINET_ID || 'KP_G1_1_101',
    allowedUids: fwSecrets.allowedUids,
    mqtt: {
      host: mqttHost,
      port: mqttPort,
      topic: mqttTopic,
      username: mqttUsername,
      password: mqttPassword,
      caCert: readEmqxCaCert(),
      credentialsConfigured:
        Boolean(mqttUsername) &&
        Boolean(mqttPassword) &&
        mqttUsername !== 'YOUR_EMQX_USERNAME' &&
        mqttPassword !== 'YOUR_EMQX_PASSWORD',
    },
  };
}
