import { Icon } from '../components';

export function SparkPage() {
  return (
    <div className="page">
      <h1>Spark</h1>
      <p className="sub">Snap a moment from your game with one key and send it to your friends.</p>
      <div className="empty spark-empty">
        <Icon n="spark" size={40} />
        <h3>Coming soon</h3>
        <p className="muted">Spark needs Alload accounts and the full desktop app, so it is not available yet. When it arrives: press a shortcut while playing, pick friends, send. Keep the streak alive to grow your Sparks.</p>
      </div>
    </div>
  );
}
