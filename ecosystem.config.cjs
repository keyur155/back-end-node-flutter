'use strict';

module.exports = {
  apps: [
    {
      name: 'reatmos-testing',
      script: 'server.js',
      cwd: __dirname,
      instances: 1,
      // Single fork instance matches Hostinger KVM 1 (1 vCPU) and current in-memory rate limiters.
      // Move rate limiting to Redis before switching to cluster mode.
      exec_mode: 'fork',
      node_args: '--max-old-space-size=512',
      env: {
        NODE_ENV: 'production',
        HOST: '127.0.0.1',
        PORT: 3001,
        TRUST_PROXY: '1',
        LOG_LEVEL: 'info',
        LOG_FORMAT: 'json',
        SHUTDOWN_TIMEOUT_MS: '10000',
      },
      // Restart and stability behavior
      autorestart: true,
      watch: false,
      max_restarts: 10,
      min_uptime: '10s',
      exp_backoff_restart_delay: 200,
      // Conservative threshold for Hostinger KVM 1 VPS (leaves headroom for OS, Nginx, and logs)
      max_memory_restart: '512M',
      // Graceful shutdown settings (exceeds SHUTDOWN_TIMEOUT_MS=10000ms)
      kill_signal: 'SIGTERM',
      kill_timeout: 12000,
      listen_timeout: 15000,
      shutdown_with_message: false,
      // Logging (pair with pm2-logrotate on VPS)
      out_file: './logs/out.log',
      error_file: './logs/error.log',
      merge_logs: true,
      log_date_format: 'YYYY-MM-DDTHH:mm:ss.SSSZ',
      time: false,
    },
  ],
};
