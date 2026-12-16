import { randomUUID } from 'crypto';
import { Injectable } from '@nestjs/common';
import { NotificationsQueueService } from '../notifications/notifications-queue.service';
import {
  SMART_REMINDER_ACTION_URL_PREFIX,
  SMART_REMINDER_TRIGGER_AUTO,
  SMART_REMINDER_TRIGGER_MANUAL,
} from './constants/risk.constants';
import { RiskBand, RiskFeatures, RiskScoreResponse } from './dto/risk.dto';

type SmartReminderTrigger = 'auto-risk' | 'manual';

const numberFormat = new Intl.NumberFormat('vi-VN', {
  maximumFractionDigits: 2,
});
const format = (value: number) => numberFormat.format(value);

const reminderMessages: Record<keyof RiskFeatures, (value: number) => string> =
  {
    lastActivityDays: (days) =>
      `Khóa học chưa ghi nhận hoạt động của bạn trong ${format(days)} ngày qua. Hãy dành một chút thời gian hôm nay để kết nối lại với nội dung đang học và duy trì nhịp độ của mình.`,
    activityCount7d: (count) =>
      `Bạn mới có ${format(count)} hoạt động học tập trong tuần qua. Thử chia thời gian học thành những buổi ngắn để dễ dàng duy trì thói quen học tập hơn nhé.`,
    expectedProgressGap: (gap) =>
      `Tiến độ của bạn hiện đang chậm hơn kế hoạch dự kiến ${format(gap)} điểm phần trăm. Bạn có thể chia nhỏ các bài học còn lại thành những mục tiêu ngắn hạn để từng bước bắt kịp lộ trình.`,
    courseProgressPercent: (progress) =>
      progress > 0
        ? `Bạn đã đi được ${format(progress)}% chặng đường của khóa học. Hãy tiếp tục với từng bài học nhỏ để tiến gần hơn đến mục tiêu hoàn thành khóa học.`
        : 'Hãy chọn bài học đầu tiên và dành một khoảng thời gian ngắn hôm nay để bắt đầu khóa học.',
    quizScoreAvgPercent: (score) =>
      `Điểm kiểm tra trung bình của bạn hiện là ${format(score)}%. Thay vì vội vàng chuyển sang nội dung mới, hãy dành thời gian củng cố những kiến thức còn chưa nắm vững.`,
    quizPassRate: (rate) =>
      `Bạn đã đạt yêu cầu ở ${format(rate * 100)}% số lượt kiểm tra. Những câu trả lời chưa chính xác là cơ hội để bạn nhận ra phần kiến thức cần cải thiện trước khi thử lại.`,
    watchRatioAvg: (ratio) =>
      `Trung bình bạn đã xem ${format(ratio * 100)}% nội dung của các video có ghi nhận tiến độ. Hãy thử chia video thành những phần nhỏ và hoàn thành từng phần theo tốc độ phù hợp với bạn.`,
    abandonedAttemptCount: (count) =>
      `Bạn vẫn còn ${format(count)} lượt làm bài chưa nộp. Hãy kiểm tra và tiếp tục những bài còn dang dở trước khi bắt đầu một bài kiểm tra mới, nếu hệ thống cho phép.`,
    lateQuizCount: (count) =>
      `Bạn có ${format(count)} lượt nộp bài sau thời hạn. Thử đặt mục tiêu hoàn thành bài kiểm tra sớm hơn hạn nộp để có thêm thời gian xem lại câu trả lời.`,
    completionVelocity: (velocity) =>
      `Với nhịp độ hiện tại, bạn hoàn thành trung bình 1 bài học mỗi ${format(1 / velocity)} ngày. Hãy thử xây dựng một lịch học phù hợp hơn bằng cách dành một khoảng thời gian cố định mỗi tuần cho khóa học.`,
    totalWatchedSeconds: (seconds) =>
      `Bạn đã tích lũy được ${format(seconds / 60)} phút học qua video. Hãy tiếp tục xây dựng thói quen học tập bằng những khoảng thời gian ngắn nhưng đều đặn.`,
    pauseCount: () =>
      'Nếu cần thêm thời gian để tiếp thu nội dung video, bạn có thể chủ động tạm dừng, ghi chú hoặc xem lại những phần kiến thức quan trọng trước khi tiếp tục.',
  };

function isReminderKey(key: string): key is keyof RiskFeatures {
  return Object.hasOwn(reminderMessages, key);
}

@Injectable()
export class RiskReminderService {
  constructor(
    private readonly notificationsQueueService: NotificationsQueueService,
  ) {}

  enqueueAutoReminderIfNeeded(score: RiskScoreResponse): void {
    if (score.band !== RiskBand.HIGH) return;

    this.notificationsQueueService.enqueueCreateNotification({
      ...this.buildMessage(score, 'auto-risk'),
      triggerKey: `${SMART_REMINDER_TRIGGER_AUTO}:${score.courseId}:${score.learnerId}`,
      triggerDate: this.toDateKey(score.calculatedAt),
    });
  }

  enqueueManualReminder(score: RiskScoreResponse, now = new Date()): void {
    this.notificationsQueueService.enqueueCreateNotification({
      ...this.buildMessage(score, 'manual'),
      triggerKey: `${SMART_REMINDER_TRIGGER_MANUAL}:${score.courseId}:${score.learnerId}:${randomUUID()}`,
      triggerDate: this.toDateKey(now),
    });
  }

  private buildMessage(
    score: RiskScoreResponse,
    trigger: SmartReminderTrigger,
  ) {
    const progressPercent = this.roundPercent(
      score.features.courseProgressPercent,
    );
    const expectedProgressGap = this.roundPercent(
      score.features.expectedProgressGap,
    );
    const factor = [...score.factors]
      .sort((a, b) => b.contribution - a.contribution)
      .find(
        ({ key, contribution, value }) =>
          isReminderKey(key) &&
          contribution > 0 &&
          Number.isFinite(value) &&
          (value > 0 ||
            (value === 0 &&
              (key === 'activityCount7d' || key === 'courseProgressPercent'))),
      );
    const message =
      factor && isReminderKey(factor.key)
        ? reminderMessages[factor.key](factor.value)
        : reminderMessages.courseProgressPercent(progressPercent);

    return {
      kind: 'direct' as const,
      targetUserId: score.learnerId,
      title: 'Nhắc nhở học tập thông minh',
      message,
      actionUrl: `${SMART_REMINDER_ACTION_URL_PREFIX}/${score.courseId}/learn`,
      metadata: {
        courseId: score.courseId,
        learnerId: score.learnerId,
        enrollmentId: score.enrollmentId,
        riskScore: score.score,
        riskBand: score.band,
        progressPercent,
        expectedProgressGap,
        topRiskFactor: factor?.label ?? 'tiến độ học tập cần được cải thiện',
        trigger,
      },
    };
  }

  private roundPercent(value: number): number {
    return Math.round(value * 100) / 100;
  }

  private toDateKey(date: Date): string {
    return date.toISOString().slice(0, 10);
  }
}
