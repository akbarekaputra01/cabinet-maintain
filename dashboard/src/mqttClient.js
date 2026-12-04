import mqtt from 'mqtt';

/**
 * Mengelola koneksi TLS MQTT ke EMQX Cloud dan meneruskan event masuk ke database + SSE.
 */
export class CabtainMqttService {
  constructor(mqttConfig, db, onEventCallback) {
    this.config = mqttConfig;
    this.db = db;
    this.onEventCallback = onEventCallback;
    this.client = null;
    this.status = {
      state: mqttConfig.credentialsConfigured ? 'connecting' : 'unconfigured',
      host: mqttConfig.host,
      port: mqttConfig.port,
      topic: mqttConfig.topic,
      lastError: null,
      lastMessageAt: null,
      connectedAt: null,
    };
  }

  getStatus() {
    return { ...this.status };
  }

  start() {
    if (!this.config.credentialsConfigured) {
      console.warn(
        '[MQTT] Kredensial belum diisi (.env maupun ../include/secrets.h). Mode lokal/simulator tetap aktif.'
      );
      this.emitStatus();
      return;
    }

    const brokerUrl = `mqtts://${this.config.host}:${this.config.port}`;
    const clientId = `cabtain-dashboard-${Math.random().toString(16).slice(2, 10)}`;

    const options = {
      clientId,
      username: this.config.username,
      password: this.config.password,
      clean: true,
      reconnectPeriod: 5000,
      connectTimeout: 10000,
      rejectUnauthorized: true,
    };

    if (this.config.caCert) {
      options.ca = this.config.caCert;
    }

    console.log(`[MQTT] Menghubungkan ke ${brokerUrl} (topic: ${this.config.topic})...`);
    this.client = mqtt.connect(brokerUrl, options);

    this.client.on('connect', () => {
      this.status.state = 'connected';
      this.status.lastError = null;
      this.status.connectedAt = new Date().toISOString();
      console.log('[MQTT] Terhubung ke EMQX Cloud.');

      this.client.subscribe(this.config.topic, { qos: 1 }, (err) => {
        if (err) {
          this.status.lastError = `Gagal subscribe: ${err.message}`;
          console.error('[MQTT] Subscribe gagal:', err.message);
        } else {
          console.log(`[MQTT] Subscribed ke ${this.config.topic}`);
        }
        this.emitStatus();
      });
    });

    this.client.on('reconnect', () => {
      this.status.state = 'reconnecting';
      this.emitStatus();
    });

    this.client.on('offline', () => {
      this.status.state = 'offline';
      this.emitStatus();
    });

    this.client.on('close', () => {
      if (this.status.state === 'connected') {
        this.status.state = 'disconnected';
        this.emitStatus();
      }
    });

    this.client.on('error', (err) => {
      this.status.state = 'error';
      this.status.lastError = err.message;
      console.error('[MQTT] Error:', err.message);
      this.emitStatus();
    });

    this.client.on('message', (topic, messageBuffer) => {
      const rawText = messageBuffer.toString('utf8');
      this.status.lastMessageAt = new Date().toISOString();

      try {
        const payload = JSON.parse(rawText);
        const result = this.db.ingestEvent(payload, 'mqtt');
        console.log(`[MQTT] ${topic} -> ${result.logEntry.event} (${result.logEntry.cabinet_id})`);
        this.onEventCallback({
          type: 'event',
          data: {
            ...result,
            stats: this.db.getStats(),
            mqtt: this.getStatus(),
          },
        });
      } catch (err) {
        console.warn(`[MQTT] Payload diabaikan (${err.message}): ${rawText}`);
      }
    });
  }

  emitStatus() {
    this.onEventCallback({
      type: 'mqtt_status',
      data: { mqtt: this.getStatus() },
    });
  }

  stop() {
    if (this.client) {
      this.client.end(true);
      this.client = null;
    }
  }
}
