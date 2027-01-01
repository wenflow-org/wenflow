// 学习指标API
import api from '../utils/api';

export interface LearningMetrics {
  lssCurrent: number;
  ktlCurrent: number;
  lfCurrent: number;
  lsbCurrent: number;
  advice?: string[];
}

export interface CurrentState {
  lss: number;
  ktl: number;
  lf: number;
  lsb: number;
  updatedAt?: string;
  advice?: string[];
  suggestion?: {
    level?: string;
    message?: string;
    action?: string;
  };
}

export interface TrendDataPoint {
  date: string;
  lss: number | null;
  ktl: number | null;
  lf: number | null;
  lsb: number | null;
}

export interface TrendData {
  days: number;
  data: TrendDataPoint[];
}

export interface MetricsHistory {
  lssHistory: Array<{ date: string; score: number }>;
  sessionHistory: Array<{ date: string; taskId?: string; durationMinutes: number; lssScore: number; completed: boolean }>;
}

export const metricsAPI = {
  /* 2027-01-01 HOME-12：读取失败不再吞成 null（调用方无法区分「没数据」与「读取失败」，
     导致四张 KPI 整块消失且没有错误说明）；唯一调用方 useLearningStateAuxLoads 已有 catch，
     可据此展示「当前状态暂时无法读取」+ 读取失败占位 + 重试。 */
  async getCurrentState(): Promise<CurrentState | null> {
    const response = await api.get<CurrentState>('/state/current');
    return response?.data || null;
  },

  async getTrends(days: number = 30): Promise<TrendData> {
    try {
      const response = await api.get<TrendData>(`/state/trends?days=${days}`);
      return response?.data || { days, data: [] };
    } catch (error: unknown) {
      console.error('获取趋势数据失败:', error);
      return { days, data: [] };
    }
  },

  async getCurrent(): Promise<LearningMetrics | null> {
    try {
      const response = await api.get<LearningMetrics>('/metrics/current');
      return response?.data || null;
    } catch (error: unknown) {
      console.error('获取学习指标失败:', error);
      return null;
    }
  },

  async getHistory(): Promise<MetricsHistory> {
    try {
      const response = await api.get<MetricsHistory>('/metrics/history');
      return response?.data || { lssHistory: [], sessionHistory: [] };
    } catch (error: unknown) {
      console.error('获取学习历史失败:', error);
      return { lssHistory: [], sessionHistory: [] };
    }
  },

  async getAdvice(): Promise<string[]> {
    try {
      const response = await api.get<string[]>('/metrics/advice');
      return response?.data || [];
    } catch (error: unknown) {
      console.error('获取学习建议失败:', error);
      return [];
    }
  }
};