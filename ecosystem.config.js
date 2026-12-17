module.exports = {
  apps: [
    {
      name: 'robotech-web',
      script: 'server.js',
      env: {
        NODE_ENV: 'production',
        PORT: 3000,
        DB_PATH: './data/robotech.db'
      }
    }
  ]
};
