// Idempotent replica set initializer for local Docker Compose MongoDB
try {
  const status = rs.status();
  if (status.ok === 1) {
    print('Replica set already initialized.');
  }
} catch (err) {
  rs.initiate({
    _id: 'rs0',
    members: [{ _id: 0, host: 'mongodb:27017' }],
  });
  print('Replica set rs0 initiated.');
}
