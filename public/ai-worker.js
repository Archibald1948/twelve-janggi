// AI 계산은 화면이 멈추지 않도록 별도 스레드에서 한다.
import { chooseMove } from '/shared/ai.js';

self.onmessage = (e) => {
  const { job, game, level } = e.data;
  let move = null;
  try {
    move = chooseMove(game, level);
  } catch (err) {
    console.error(err);
  }
  self.postMessage({ job, move });
};
