namespace MelodyTrack.Rewrite.Domain;

public sealed record CalendarParticipant(ClientId ClientId, AppointmentStatus Status);

/// <summary>A single shared meeting; participant results remain independent.</summary>
public sealed record CalendarMeeting(Guid Id, DateTimeOffset StartsAt, LessonDuration Duration,
    StaffId StaffId, ServiceId ServiceId, RoomId? RoomId, IReadOnlyList<CalendarParticipant> Participants)
{
    public DateTimeOffset EndsAt => StartsAt.Add(Duration.ToTimeSpan());
}
