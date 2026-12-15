using CSharpFunctionalExtensions;

namespace MelodyTrack.Rewrite.Domain.Rules;

/// <summary>Creates a validated shared meeting with one or two independent participants.</summary>
public static class CalendarMeetingRules
{
    public static Result<CalendarMeeting, ErrorList> Create(Guid id, DateTimeOffset startsAt,
        LessonDuration duration, StaffId staffId, ServiceId serviceId, RoomId? roomId,
        IReadOnlyList<CalendarParticipant>? participants)
    {
        var validation = Validation.Collect(Validation.Identifier(id), Validation.Identifier(staffId.Value, "staffId"),
            Validation.Identifier(serviceId.Value, "serviceId"),
            participants is null || participants.Count is < 1 or > 2
                ? ErrorList.Single(new SchedulingError.InvalidAppointmentCount(participants?.Count ?? 0), "clientIds")
                : Validation.Collect(participants.Select(item => item is null
                    ? ErrorList.Single(new ModelError.InvalidValue(), "clientIds")
                    : Validation.Identifier(item.ClientId.Value, "clientIds")).ToArray()),
            startsAt.Offset != TimeSpan.Zero || !SchoolTime.IsWholeHour(startsAt)
                ? ErrorList.Single(new AppointmentError.StartNotOnWholeHour(), "startsAt")
                : UnitResult.Success<ErrorList>());
        if (validation.IsFailure) return validation.Error;
        var validParticipants = participants!.Select(item => item!).ToArray();
        if (validParticipants.Select(item => item.ClientId).Distinct().Count() != validParticipants.Length)
            return ErrorList.Single(new ModelError.InvalidValue(), "clientIds");
        return new CalendarMeeting(id, startsAt, duration, staffId, serviceId, roomId, validParticipants);
    }
}
