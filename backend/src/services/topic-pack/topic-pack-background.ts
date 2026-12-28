/** Topic Pack 域访问后台任务追踪器的单一桥接入口（避免多文件重复耦合 jobs 域）。 */
export { runBackgroundTask } from '../jobs/background-task-tracker.service';
