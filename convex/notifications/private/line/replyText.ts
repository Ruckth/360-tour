/** One text in answer to what somebody just wrote to us on LINE. A reply costs nothing of the month's messages. */
export const replyText = (token: string, replyToken: string, text: string) => fetch('https://api.line.me/v2/bot/message/reply', {
	method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, signal: AbortSignal.timeout(15_000),
	body: JSON.stringify({ replyToken, messages: [{ type: 'text', text }] }),
});
