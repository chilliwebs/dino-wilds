// Quick test: verify RTDB rules allow write + read from a browser-like client
const DB_URL = 'https://dino-wilds-default-rtdb.firebaseio.com';

async function main() {
  // 1. Write a test room
  const putRes = await fetch(`${DB_URL}/rooms/TEST1234.json`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ updated: Date.now() })
  });
  console.log('WRITE status:', putRes.status);
  console.log('WRITE body:', await putRes.text());

  // 2. Read it back
  const getRes = await fetch(`${DB_URL}/rooms.json`);
  console.log('READ status:', getRes.status);
  console.log('READ body:', await getRes.text());

  // 3. Test the expiration rule: try writing a room with an old timestamp (> 1 hour ago)
  const oldRes = await fetch(`${DB_URL}/rooms/OLDTEST.json`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ updated: Date.now() - 2 * 60 * 60 * 1000 }) // 2 hours ago
  });
  console.log('EXPIRED-WRITE status (should be rejected):', oldRes.status);
  console.log('EXPIRED-WRITE body:', await oldRes.text());

  // 4. Cleanup test data
  const delRes = await fetch(`${DB_URL}/rooms/TEST1234.json`, { method: 'DELETE' });
  console.log('DELETE status:', delRes.status);
}

main().catch(e => console.error('Test failed:', e));