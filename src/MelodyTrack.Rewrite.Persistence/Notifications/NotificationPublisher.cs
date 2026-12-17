using CSharpFunctionalExtensions;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Domain.Rules;

namespace MelodyTrack.Rewrite.Persistence.Notifications;

/// <summary>Writes a notification inside the caller's transaction so it commits with its source change.</summary>
public sealed class NotificationPublisher
{
    /// <summary>Persists a validated notification without opening or committing a transaction.</summary>
    public async Task<UnitResult<ErrorList>> PublishAsync(DatabaseTransaction transaction, NotificationId id,
        Actor recipient, NotificationEvent subject, DateTimeOffset now, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var notification = NotificationRules.Create(id, recipient, subject, now);
        if (notification.IsFailure) return notification.Error;
        var fields = GetFields(subject);
        var inserted = await transaction.Query("""
            INSERT INTO public.notifications (id, recipient_type, recipient_staff_id, recipient_client_id,
                event_kind, subject_id, related_id, previous_start, current_start, topic_ids, created_at,
                moved_count, transferred_count, assigned_count, cancelled_count)
            VALUES (@id, @recipientType, @staffId, @clientId, @eventKind, @subjectId, @relatedId,
                @previousStart, @currentStart, @topicIds, @createdAt,
                @movedCount, @transferredCount, @assignedCount, @cancelledCount)
            ON CONFLICT (id) DO NOTHING
            RETURNING id
            """).WithParameter("id", id.Value)
            .WithParameter("recipientType", recipient is Actor.Staff ? "staff" : "client")
            .WithParameter("staffId", recipient is Actor.Staff staff ? staff.Id.Value : null)
            .WithParameter("clientId", recipient is Actor.Client client ? client.Id.Value : null)
            .WithParameter("eventKind", fields.EventKind).WithParameter("subjectId", fields.SubjectId)
            .WithParameter("relatedId", fields.RelatedId).WithParameter("previousStart", fields.PreviousStart)
            .WithParameter("currentStart", fields.CurrentStart).WithParameter("topicIds", fields.TopicIds ?? [])
            .WithParameter("movedCount", fields.MovedCount, System.Data.DbType.Int32)
            .WithParameter("transferredCount", fields.TransferredCount, System.Data.DbType.Int32)
            .WithParameter("assignedCount", fields.AssignedCount, System.Data.DbType.Int32)
            .WithParameter("cancelledCount", fields.CancelledCount, System.Data.DbType.Int32)
            .WithParameter("createdAt", notification.Value.CreatedAt).GetSingleOrDefaultAsync<Guid?>(cancellationToken);
        if (inserted is not null) return UnitResult.Success<ErrorList>();

        var matches = await transaction.Query("""
            SELECT EXISTS(SELECT 1 FROM public.notifications
                WHERE id = @id AND recipient_type = @recipientType
                    AND recipient_staff_id IS NOT DISTINCT FROM @staffId
                    AND recipient_client_id IS NOT DISTINCT FROM @clientId
                    AND event_kind = @eventKind AND subject_id = @subjectId
                    AND related_id IS NOT DISTINCT FROM @relatedId
                    AND previous_start IS NOT DISTINCT FROM @previousStart
                    AND current_start IS NOT DISTINCT FROM @currentStart
                    AND topic_ids = @topicIds AND created_at = @createdAt
                    AND moved_count IS NOT DISTINCT FROM @movedCount
                    AND transferred_count IS NOT DISTINCT FROM @transferredCount
                    AND assigned_count IS NOT DISTINCT FROM @assignedCount
                    AND cancelled_count IS NOT DISTINCT FROM @cancelledCount)
            """).WithParameter("id", id.Value)
            .WithParameter("recipientType", recipient is Actor.Staff ? "staff" : "client")
            .WithParameter("staffId", recipient is Actor.Staff existingStaff ? existingStaff.Id.Value : null)
            .WithParameter("clientId", recipient is Actor.Client existingClient ? existingClient.Id.Value : null)
            .WithParameter("eventKind", fields.EventKind).WithParameter("subjectId", fields.SubjectId)
            .WithParameter("relatedId", fields.RelatedId).WithParameter("previousStart", fields.PreviousStart)
            .WithParameter("currentStart", fields.CurrentStart).WithParameter("topicIds", fields.TopicIds ?? [])
            .WithParameter("movedCount", fields.MovedCount, System.Data.DbType.Int32)
            .WithParameter("transferredCount", fields.TransferredCount, System.Data.DbType.Int32)
            .WithParameter("assignedCount", fields.AssignedCount, System.Data.DbType.Int32)
            .WithParameter("cancelledCount", fields.CancelledCount, System.Data.DbType.Int32)
            .WithParameter("createdAt", notification.Value.CreatedAt).GetSingleAsync<bool>(cancellationToken);
        return matches ? UnitResult.Success<ErrorList>()
            : UnitResult.Failure(ErrorList.Single(new ModelError.Duplicate(), "notificationId"));
    }

    private static NotificationFields GetFields(NotificationEvent subject) => subject switch
    {
        NotificationEvent.CourseAssigned value => new("courseAssigned", value.EnrollmentId.Value),
        NotificationEvent.HomeworkAssigned value => new("homeworkAssigned", value.AssignmentId.Value,
            value.AppointmentId.Value),
        NotificationEvent.TopicsOpened value => new("topicsOpened", value.EnrollmentId.Value,
            TopicIds: value.TopicIds.Select(topicId => topicId.Value).Order().ToArray()),
        NotificationEvent.AppointmentCreated value => new("appointmentCreated", value.AppointmentId.Value),
        NotificationEvent.AppointmentMoved value => new("appointmentMoved", value.AppointmentId.Value,
            PreviousStart: value.PreviousStart.ToUniversalTime(), CurrentStart: value.CurrentStart.ToUniversalTime()),
        NotificationEvent.AppointmentCancelled value => new("appointmentCancelled", value.AppointmentId.Value),
        NotificationEvent.CalendarSeriesChanged value => new("calendarSeriesChanged", value.SeriesId, value.CommandId,
            value.PreviousStart?.ToUniversalTime(), value.CurrentStart?.ToUniversalTime(),
            MovedCount: value.MovedCount, TransferredCount: value.TransferredCount,
            AssignedCount: value.AssignedCount, CancelledCount: value.CancelledCount),
        NotificationEvent.VacationRequestChanged value => new("vacationRequestChanged", value.RequestId.Value,
            value.CommandId),
        NotificationEvent.VacationChanged value => new("vacationChanged", value.VacationId.Value,
            value.CommandId),
        NotificationEvent.WorkingScheduleChanged value => new("workingScheduleChanged", value.StaffId.Value,
            value.CommandId),
        NotificationEvent.WorkingScheduleRequestCreated value => new("workingScheduleRequestCreated", value.StaffId.Value,
            value.RequestId),
        _ => throw new ArgumentOutOfRangeException(nameof(subject))
    };

    private sealed record NotificationFields(string EventKind, Guid SubjectId, Guid? RelatedId = null,
        DateTimeOffset? PreviousStart = null, DateTimeOffset? CurrentStart = null, Guid[]? TopicIds = null,
        int? MovedCount = null, int? TransferredCount = null, int? AssignedCount = null, int? CancelledCount = null);
}
