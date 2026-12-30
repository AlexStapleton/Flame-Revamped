// Runs `task` every `minutes` minutes, on the clock (15 -> :00, :15, :30, :45).
// Replaces node-schedule, whose cron-parser dependency has an advisory with no
// compatible fix, and which only ran two fixed intervals. `task` handles its
// own errors. Returns a function that stops the schedule.
const everyMinutes = (minutes, task) => {
  const stepMs = minutes * 60 * 1000;
  let timer;

  const arm = (after) => {
    const next = (Math.floor(after / stepMs) + 1) * stepMs;
    timer = setTimeout(() => {
      const now = Date.now();
      // A timer can fire a few ms early; count from the slot it was for, or it
      // would run twice. Further off means the clock was changed: use it as is.
      arm(next - now < 1000 ? Math.max(now, next) : now);
      task();
    }, next - Date.now());
  };

  arm(Date.now());
  return () => clearTimeout(timer);
};

module.exports = everyMinutes;
