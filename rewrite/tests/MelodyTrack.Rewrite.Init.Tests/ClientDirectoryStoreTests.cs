using MelodyTrack.Rewrite.Application;
using MelodyTrack.Rewrite.Domain;
using MelodyTrack.Rewrite.Persistence;
using MelodyTrack.Rewrite.Persistence.Clients;
using MelodyTrack.Rewrite.Persistence.Security;
using Npgsql;
using Xunit;

namespace MelodyTrack.Rewrite.Init.Tests;

public sealed class ClientDirectoryStoreTests(PostgreSqlFixture fixture) : IClassFixture<PostgreSqlFixture>
{
    private static CancellationToken Token => TestContext.Current.CancellationToken;
    private static readonly Guid Source = Guid.Parse("019a2c63-8c00-7000-8000-000000000011");
    private static readonly Guid Kind = Guid.Parse("019a2c63-8c00-7000-8000-000000000021");
    private static readonly Guid First = Guid.Parse("019a2c63-8c00-7000-8000-000000000001");
    private static readonly Guid Second = Guid.Parse("019a2c63-8c00-7000-8000-000000000002");

    [Theory]
    [InlineData("alpha first")]
    [InlineData("  FIRST   ALPHA  ")]
    public async Task Read_ExactNameParts_MatchesAnyOrderAndNormalizesWhitespaceAndCase(string query)
    {
        await WithStore(async store =>
        {
            var page = await store.ReadAsync(new(Q: query), new StaffId(), Token, false);

            Assert.Equal(First, Assert.Single(page.Items).Id);
        });
    }

    [Fact]
    public async Task Read_OwnClients_FiltersBeforeCountingAndPaging()
    {
        var teacher = Guid.Parse("019a2c63-8c00-7000-8000-000000000041");
        var otherTeacher = Guid.Parse("019a2c63-8c00-7000-8000-000000000042");
        await WithStore(async store =>
        {
            var page = await store.ReadAsync(new(Archive: "all", PageSize: 1), new(teacher), Token, true);
            var otherClientsSearch = await store.ReadAsync(new(Q: "Second Beta", Archive: "all"), new(teacher), Token, true);

            Assert.Equal(1, page.TotalCount);
            Assert.Equal(1, page.TotalPages);
            Assert.Equal(First, Assert.Single(page.Items).Id);
            Assert.Empty(otherClientsSearch.Items);
            Assert.Equal(0, otherClientsSearch.TotalCount);
        }, async database =>
        {
            await database.Query("""
                INSERT INTO public.calendar_meetings(id, staff_id) VALUES
                    ('019a2c63-8c00-7000-8000-000000000043', @teacher),
                    ('019a2c63-8c00-7000-8000-000000000044', @otherTeacher);
                INSERT INTO public.calendar_meeting_participants(meeting_id, client_id) VALUES
                    ('019a2c63-8c00-7000-8000-000000000043', @first),
                    ('019a2c63-8c00-7000-8000-000000000044', @second)
                """).WithParameter("teacher", teacher).WithParameter("otherTeacher", otherTeacher)
                .WithParameter("first", First).WithParameter("second", Second).ExecuteAsync(Token);
        });
    }

    [Fact]
    public async Task Read_AppointmentSummaries_ApplyParticipantStatusScopeTimeAndSortBeforePaging()
    {
        var reader = Guid.Parse("019a2c63-8c00-7000-8000-000000000051");
        var otherTeacher = Guid.Parse("019a2c63-8c00-7000-8000-000000000052");
        var now = DateTimeOffset.FromUnixTimeSeconds(DateTimeOffset.UtcNow.ToUnixTimeSeconds());
        var from = now.AddHours(1);
        var to = now.AddHours(6);
        var latestVisitId = Guid.Parse("019a2c63-8c00-7000-8000-000000000053");
        var olderVisitId = Guid.Parse("019a2c63-8c00-7000-8000-000000000054");
        var pairId = Guid.Parse("019a2c63-8c00-7000-8000-000000000055");
        var pastScheduledId = Guid.Parse("019a2c63-8c00-7000-8000-000000000056");
        var cancelledId = Guid.Parse("019a2c63-8c00-7000-8000-000000000057");
        var burnedId = Guid.Parse("019a2c63-8c00-7000-8000-000000000058");
        var crossingStartId = Guid.Parse("019a2c63-8c00-7000-8000-000000000059");
        var foreignUpcomingId = Guid.Parse("019a2c63-8c00-7000-8000-000000000060");
        var ownUpcomingId = Guid.Parse("019a2c63-8c00-7000-8000-000000000061");
        var tooLateId = Guid.Parse("019a2c63-8c00-7000-8000-000000000062");

        await WithStore(async store =>
        {
            var ownScope = new ClientDirectoryScheduleScope(PermissionDataScope.Own, PermissionTimeScope.CurrentMonth,
                from, to);
            var ownPage = await store.ReadAsync(new(Archive: "all", Sort: "nextAppointment:asc", PageSize: 1)
                { ScheduleScope = ownScope }, new(reader), Token, false);
            var availableScope = ownScope with { DataScope = PermissionDataScope.Available };
            var availablePage = await store.ReadAsync(new(Archive: "all") { ScheduleScope = availableScope },
                new(reader), Token, false);

            Assert.Equal(3, ownPage.TotalCount);
            Assert.Equal(First, Assert.Single(ownPage.Items).Id);
            Assert.Equal(ownUpcomingId, ownPage.Items[0].NextAppointmentId);
            Assert.Equal(now.AddHours(4), ownPage.Items[0].NextAppointmentAt);
            Assert.Equal(latestVisitId, ownPage.Items[0].LastAttendedAppointmentId);
            Assert.Equal(now.AddMinutes(-30), ownPage.Items[0].LastAttendedAt);
            var firstClient = availablePage.Items.Single(item => item.Id == First);
            Assert.Equal(crossingStartId, firstClient.NextAppointmentId);
            Assert.Equal(now.AddMinutes(30), firstClient.NextAppointmentAt);
            var secondClient = availablePage.Items.Single(item => item.Id == Second);
            Assert.Null(secondClient.LastAttendedAppointmentId);
            Assert.Null(secondClient.NextAppointmentId);

            var nullsDown = await store.ReadAsync(new(Archive: "all", Sort: "lastAttended:desc", PageSize: 1)
                { ScheduleScope = availableScope }, new(reader), Token, false);
            Assert.Equal(First, Assert.Single(nullsDown.Items).Id);
            var secondNextPage = await store.ReadAsync(new(Archive: "all", Sort: "nextAppointment:asc", Page: 2,
                PageSize: 1) { ScheduleScope = ownScope }, new(reader), Token, false);
            Assert.Equal(Second, Assert.Single(secondNextPage.Items).Id);
            Assert.Null(secondNextPage.Items[0].NextAppointmentAt);
            var unrestricted = await store.ReadAsync(new(Archive: "all")
                { ScheduleScope = new(PermissionDataScope.Available, PermissionTimeScope.Any, null, null) },
                new(reader), Token, false);
            Assert.Equal(crossingStartId, unrestricted.Items.Single(item => item.Id == First).NextAppointmentId);
            var withoutSchedule = await store.ReadAsync(new(Archive: "all"), new(reader), Token, false);
            Assert.All(withoutSchedule.Items, item =>
            {
                Assert.Null(item.LastAttendedAt);
                Assert.Null(item.LastAttendedAppointmentId);
                Assert.Null(item.NextAppointmentAt);
                Assert.Null(item.NextAppointmentId);
            });
        }, async database =>
        {
            await database.Query("""
                INSERT INTO public.calendar_meetings(id, starts_at, staff_id) VALUES
                    (@latestVisit, @latestAt, @reader), (@olderVisit, @olderAt, @reader),
                    (@pair, @pairAt, @reader), (@pastScheduled, @pastAt, @reader),
                    (@cancelled, @cancelledAt, @reader), (@burned, @burnedAt, @reader),
                    (@crossingStart, @crossingStartAt, @otherTeacher), (@foreignUpcoming, @foreignAt, @otherTeacher),
                    (@ownUpcoming, @ownAt, @reader), (@tooLate, @tooLateAt, @reader);
                INSERT INTO public.calendar_meeting_participants(meeting_id, client_id, status) VALUES
                    (@latestVisit, @first, 'completed'), (@olderVisit, @first, 'completed'),
                    (@pair, @first, 'completed'), (@pair, @second, 'scheduled'),
                    (@pastScheduled, @first, 'scheduled'), (@cancelled, @first, 'cancelled'),
                    (@burned, @first, 'burned'), (@crossingStart, @first, 'scheduled'),
                    (@foreignUpcoming, @first, 'scheduled'), (@ownUpcoming, @first, 'scheduled'),
                    (@tooLate, @first, 'scheduled')
                """).WithParameter("latestVisit", latestVisitId).WithParameter("latestAt", now.AddMinutes(-30))
                .WithParameter("olderVisit", olderVisitId).WithParameter("olderAt", now.AddDays(-2))
                .WithParameter("pair", pairId).WithParameter("pairAt", now.AddHours(-2))
                .WithParameter("pastScheduled", pastScheduledId).WithParameter("pastAt", now.AddMinutes(-1))
                .WithParameter("cancelled", cancelledId).WithParameter("cancelledAt", now.AddHours(1))
                .WithParameter("burned", burnedId).WithParameter("burnedAt", now.AddHours(1.5))
                .WithParameter("crossingStart", crossingStartId).WithParameter("crossingStartAt", now.AddMinutes(30))
                .WithParameter("foreignUpcoming", foreignUpcomingId).WithParameter("foreignAt", now.AddHours(2))
                .WithParameter("ownUpcoming", ownUpcomingId).WithParameter("ownAt", now.AddHours(4))
                .WithParameter("tooLate", tooLateId).WithParameter("tooLateAt", now.AddHours(8))
                .WithParameter("reader", reader).WithParameter("otherTeacher", otherTeacher)
                .WithParameter("first", First).WithParameter("second", Second).ExecuteAsync(Token);
            await database.Query("UPDATE public.calendar_meetings SET duration_minutes=120 WHERE id=@id")
                .WithParameter("id", latestVisitId).ExecuteAsync(Token);
        });
    }

    [Fact]
    public async Task Read_ExactNameParts_TreatsEAndYoAsEquivalent()
    {
        await WithStore(async store =>
        {
            var page = await store.ReadAsync(new(Q: "сем ёг"), new StaffId(), Token, false);

            Assert.Equal(First, Assert.Single(page.Items).Id);
        }, async database =>
        {
            await database.Query("UPDATE public.clients SET first_name='Егор',last_name='Семёнов' WHERE id=@id")
                .WithParameter("id", First).ExecuteAsync(Token);
        });
    }

    [Fact]
    public async Task Read_ExactNameWithMiddleName_MatchesBothOrders()
    {
        await WithStore(async store =>
        {
            var surnameFirst = await store.ReadAsync(new(Q: "Alpha First Middle"), new StaffId(), Token, false);
            var firstNameFirst = await store.ReadAsync(new(Q: "First Alpha Middle"), new StaffId(), Token, false);

            Assert.Equal(First, Assert.Single(surnameFirst.Items).Id);
            Assert.Equal(First, Assert.Single(firstNameFirst.Items).Id);
        }, async database =>
        {
            await database.Query("UPDATE public.clients SET middle_name='Middle' WHERE id=@id")
                .WithParameter("id", First).ExecuteAsync(Token);
        });
    }

    [Theory]
    [InlineData("Alphx Firsx", true)]
    [InlineData("Alxxa Firxx", false)]
    public async Task Read_FuzzyName_UsesPerWordDistanceAndTotalErrorBudget(string query, bool matches)
    {
        await WithStore(async store =>
        {
            var page = await store.ReadAsync(new(Q: query), new StaffId(), Token, false);

            Assert.Equal(matches ? 1 : 0, page.TotalCount);
        });
    }

    [Fact]
    public async Task Read_FuzzyName_FindsShortTypoAtStartOfNamePart()
    {
        await WithStore(async store =>
        {
            var page = await store.ReadAsync(new(Q: "багд"), new StaffId(), Token, false);

            Assert.Equal(First, Assert.Single(page.Items).Id);
        }, async database =>
        {
            await database.Query("UPDATE public.clients SET first_name='Богдан' WHERE id=@id")
                .WithParameter("id", First).ExecuteAsync(Token);
        });
    }

    [Fact]
    public async Task Read_FuzzyName_PrefersOneEditMatchOverTwoEditMatch()
    {
        await WithStore(async store =>
        {
            var oneEdit = await store.ReadAsync(new(Q: "Bogdanov", Archive: "all"), new StaffId(), Token, false);

            Assert.Equal(First, Assert.Single(oneEdit.Items).Id);
        }, async database =>
        {
            await database.Query("UPDATE public.clients SET first_name=CASE WHEN id=@first THEN 'Bogdanox' ELSE 'Bogdanxx' END WHERE id IN (@first,@second)")
                .WithParameter("first", First).WithParameter("second", Second).ExecuteAsync(Token);
        });
    }

    [Fact]
    public async Task Read_FuzzyName_ExpandsPastOneEditOnlyWhenNoOneEditMatchExists()
    {
        await WithStore(async store =>
        {
            var page = await store.ReadAsync(new(Q: "Bogdanov", Archive: "all"), new StaffId(), Token, false);

            Assert.Equal(Second, Assert.Single(page.Items).Id);
        }, async database =>
        {
            await database.Query("UPDATE public.clients SET first_name=CASE WHEN id=@first THEN 'Unrelated' ELSE 'Bogdanxx' END WHERE id IN (@first,@second)")
                .WithParameter("first", First).WithParameter("second", Second).ExecuteAsync(Token);
        });
    }

    [Fact]
    public async Task Read_ExactNameParts_DoesNotMatchSeveralWordsAgainstOneNamePart()
    {
        await WithStore(async store =>
        {
            var page = await store.ReadAsync(new(Q: "Alpha Beta", Archive: "all"), new StaffId(), Token, false);

            Assert.Empty(page.Items);
        }, async database =>
        {
            await database.Query("UPDATE public.clients SET first_name='AlphaBeta',last_name='Other' WHERE id=@id")
                .WithParameter("id", First).ExecuteAsync(Token);
        });
    }

    [Fact]
    public async Task Read_FuzzyName_EqualCandidatesRemainTogetherBeforePagination()
    {
        await WithStore(async store =>
        {
            var firstPage = await store.ReadAsync(new(Q: "Bogdanov", Archive: "all", PageSize: 1), new StaffId(), Token, false);
            var secondPage = await store.ReadAsync(new(Q: "Bogdanov", Archive: "all", Page: 2, PageSize: 1), new StaffId(), Token, false);

            Assert.Equal(2, firstPage.TotalCount);
            Assert.Equal(2, firstPage.TotalPages);
            Assert.Equal(2, secondPage.TotalCount);
            Assert.Equal(First, Assert.Single(firstPage.Items).Id);
            Assert.Equal(Second, Assert.Single(secondPage.Items).Id);
        }, async database =>
        {
            await database.Query("UPDATE public.clients SET first_name='Bogdanox' WHERE id IN (@first,@second)")
                .WithParameter("first", First).WithParameter("second", Second).ExecuteAsync(Token);
        });
    }

    [Fact]
    public async Task Read_SearchFiltersCandidatesBeforeExactPriorityAndFuzzyDistanceSelection()
    {
        await WithStore(async store =>
        {
            var page = await store.ReadAsync(new(Q: "Bogdanov", Archive: "active", WithoutSource: true), new StaffId(), Token, false);

            Assert.Equal(Second, Assert.Single(page.Items).Id);
            Assert.Equal(1, page.TotalCount);
        }, async database =>
        {
            await database.Query("""
                UPDATE public.clients SET first_name='Bogdanov' WHERE id=@first;
                UPDATE public.clients SET first_name='Bogdanox' WHERE id=@second;
                UPDATE public.clients SET first_name='Bogdanxx' WHERE is_archived;
                """).WithParameter("first", First).WithParameter("second", Second).ExecuteAsync(Token);
        });
    }

    [Fact]
    public async Task Read_FuzzyName_DoesNotMatchAnArbitraryNameFragment()
    {
        await WithStore(async store =>
        {
            var page = await store.ReadAsync(new(Q: "defghijk"), new StaffId(), Token, false);

            Assert.Empty(page.Items);
        }, async database =>
        {
            await database.Query("UPDATE public.clients SET last_name='Abcdefg',first_name='Hijklmn' WHERE id=@id")
                .WithParameter("id", First).ExecuteAsync(Token);
        });
    }

    [Fact]
    public async Task Read_ExactNameMatch_SuppressesFuzzyNameMatchesBeforePagination()
    {
        await WithStore(async store =>
        {
            var page = await store.ReadAsync(new(Q: "Alpha First", Archive: "all", PageSize: 1), new StaffId(), Token, false);

            Assert.Equal(1, page.TotalCount);
            Assert.Equal(1, page.TotalPages);
            Assert.Equal(First, Assert.Single(page.Items).Id);
        }, async database =>
        {
            await database.Query("UPDATE public.clients SET first_name='Firs',last_name='Alpha' WHERE id=@id")
                .WithParameter("id", Second).ExecuteAsync(Token);
        });
    }

    [Fact]
    public async Task Read_ContactMatch_IsNotAnIndependentSearchReason()
    {
        var contactId = Guid.Parse("019a2c63-8c00-7000-8000-000000000051");

        await WithStore(async store =>
        {
            var page = await store.ReadAsync(new(Q: "Alpha First", SourceId: Source), new StaffId(), Token, false);

            Assert.Empty(page.Items);
            Assert.Equal(0, page.TotalCount);
        }, async database =>
        {
            using var protector = new PersonalDataProtector("test", new Dictionary<string, string>
            {
                ["test"] = Convert.ToBase64String(Enumerable.Repeat((byte)29, 32).ToArray())
            });
            var protection = new ClientDataProtection(protector);
            await database.Query("UPDATE public.clients SET first_name='Unrelated',last_name='Person' WHERE id=@id")
                .WithParameter("id", First).ExecuteAsync(Token);
            await database.Query("INSERT INTO public.client_contacts(id,client_id,kind_id,protected_value,is_primary) VALUES (@id,@owner,@kind,@value,false)")
                .WithParameter("id", contactId).WithParameter("owner", First).WithParameter("kind", Kind)
                .WithParameter("value", protection.ProtectValue(new(First), new(contactId), "Alpha First"))
                .ExecuteAsync(Token);
        });
    }

    [Fact]
    public async Task Read_NameSearchBeyondLegacyExtensionLimit_RemainsLiteralAndDoesNotSearchContacts()
    {
        await WithStore(async store =>
        {
            var byName = await store.ReadAsync(new(Q: new string('A', 300)), new StaffId(), Token, false);
            var missingName = await store.ReadAsync(new(Q: new string('B', 300)), new StaffId(), Token, false);
            var byContact = await store.ReadAsync(new(Q: "79990000000"), new StaffId(), Token, false);

            Assert.Equal(First, Assert.Single(byName.Items).Id);
            Assert.Empty(missingName.Items);
            Assert.Empty(byContact.Items);
        }, async database =>
        {
            await database.Query("UPDATE public.clients SET last_name=@name WHERE id=@id")
                .WithParameter("name", new string('A', 300)).WithParameter("id", First).ExecuteAsync(Token);
        });
    }

    [Fact]
    public async Task Read_NameSearch_TreatsPercentAndUnderscoreAsLiteralCharacters()
    {
        await WithStore(async store =>
        {
            var page = await store.ReadAsync(new(Q: "50%_off"), new StaffId(), Token, false);

            Assert.Equal(First, Assert.Single(page.Items).Id);
        }, async database =>
        {
            await database.Query("UPDATE public.clients SET last_name='50%_off',first_name='Item' WHERE id=@id")
                .WithParameter("id", First).ExecuteAsync(Token);
        });
    }

    [Fact]
    public async Task Read_PhoneSearch_DoesNotMatchContactValues()
    {
        await WithStore(async store =>
        {
            var page = await store.ReadAsync(new(Q: "+7 900 123 45 67", Archive: "all", PageSize: 1), new StaffId(), Token, false);

            Assert.Empty(page.Items);
            Assert.Equal(0, page.TotalCount);
        });
    }

    [Fact]
    public async Task Read_ShortNameSearch_DoesNotUseTypoTolerance()
    {
        await WithStore(async store =>
        {
            var page = await store.ReadAsync(new(Q: "Abx"), new StaffId(), Token, false);

            Assert.Empty(page.Items);
        }, async database =>
        {
            await database.Query("UPDATE public.clients SET first_name='Abcde' WHERE id=@id")
                .WithParameter("id", First).ExecuteAsync(Token);
        });
    }

    [Fact]
    public async Task Read_OrdinaryPagination_ReturnsStableDisjointPagesAndEmptyResults()
    {
        await WithStore(async store =>
        {
            var first = await store.ReadAsync(new(Archive: "all", Page: 1, PageSize: 1), new StaffId(), Token, false);
            var second = await store.ReadAsync(new(Archive: "all", Page: 2, PageSize: 1), new StaffId(), Token, false);
            var third = await store.ReadAsync(new(Archive: "all", Page: 3, PageSize: 1), new StaffId(), Token, false);
            var emptyPage = await store.ReadAsync(new(Archive: "all", Page: 4, PageSize: 1), new StaffId(), Token, false);
            var noMatches = await store.ReadAsync(new(Q: "no such synthetic client", Archive: "all"), new StaffId(), Token, false);

            Assert.Equal(3, first.TotalCount);
            Assert.Equal(3, first.TotalPages);
            Assert.Equal(3, second.TotalCount);
            Assert.Equal(3, third.TotalPages);
            Assert.Equal([First], first.Items.Select(item => item.Id));
            Assert.Equal([Second], second.Items.Select(item => item.Id));
            Assert.Equal([Guid.Parse("019a2c63-8c00-7000-8000-000000000003")], third.Items.Select(item => item.Id));
            Assert.Empty(emptyPage.Items);
            Assert.Equal(3, emptyPage.TotalCount);
            Assert.Empty(noMatches.Items);
            Assert.Equal(0, noMatches.TotalCount);
            Assert.Equal(0, noMatches.TotalPages);
        });
    }

    [Fact]
    public async Task Read_Contacts_MapsOwnerKindValueCommentAndPrimaryForEachContact()
    {
        var secondaryId = Guid.Parse("019a2c63-8c00-7000-8000-000000000033");

        await WithStore(async store =>
        {
            var page = await store.ReadAsync(new(Q: "First Alpha", Archive: "all"), new StaffId(), Token, false);

            var entry = Assert.Single(page.Items);
            Assert.Equal(First, entry.Id);
            var contacts = entry.Contacts.OrderBy(contact => contact.Id).ToArray();
            Assert.Collection(contacts,
                contact =>
                {
                    Assert.Equal(Guid.Parse("019a2c63-8c00-7000-8000-000000000031"), contact.Id);
                    Assert.Equal(Kind, contact.KindId);
                    Assert.Equal("Synthetic phone", contact.KindName);
                    Assert.Equal("phone", contact.Format);
                    Assert.Equal("+7 999 000 00 00", contact.Value);
                    Assert.Equal("Synthetic comment", contact.Comment);
                    Assert.True(contact.IsPrimary);
                },
                contact =>
                {
                    Assert.Equal(secondaryId, contact.Id);
                    Assert.Equal(Kind, contact.KindId);
                    Assert.Equal("Synthetic phone", contact.KindName);
                    Assert.Equal("phone", contact.Format);
                    Assert.Equal("+7 999 111 22 33", contact.Value);
                    Assert.Equal("Secondary synthetic contact", contact.Comment);
                    Assert.False(contact.IsPrimary);
                });
        }, async database =>
        {
            using var protector = new PersonalDataProtector("test", new Dictionary<string, string>
            {
                ["test"] = Convert.ToBase64String(Enumerable.Repeat((byte)29, 32).ToArray())
            });
            var protection = new ClientDataProtection(protector);
            await database.Query("""
                INSERT INTO public.client_contacts(id,client_id,kind_id,protected_value,protected_comment,is_primary)
                VALUES (@id,@owner,@kind,@value,@comment,false)
                """).WithParameter("id", secondaryId).WithParameter("owner", First).WithParameter("kind", Kind)
                .WithParameter("value", protection.ProtectValue(new(First), new(secondaryId), "+7 999 111 22 33"))
                .WithParameter("comment", protection.ProtectComment(new(First), new(secondaryId), "Secondary synthetic contact"))
                .ExecuteAsync(Token);
        });
    }

    [Fact]
    public async Task Read_NameSearch_StillReturnsDecryptedContactsForMatchingClients()
    {
        var firstEmailKind = Guid.Parse("019a2c63-8c00-7000-8000-000000000041");
        var secondEmailKind = Guid.Parse("019a2c63-8c00-7000-8000-000000000042");
        var linkKind = Guid.Parse("019a2c63-8c00-7000-8000-000000000043");
        var firstEmail = Guid.Parse("019a2c63-8c00-7000-8000-000000000044");
        var secondEmail = Guid.Parse("019a2c63-8c00-7000-8000-000000000045");
        var link = Guid.Parse("019a2c63-8c00-7000-8000-000000000046");

        await WithStore(async store =>
        {
            var emailPage = await store.ReadAsync(new(Q: "First", Archive: "all"), new StaffId(), Token, false);
            var linkPage = await store.ReadAsync(new(Q: "Second", Archive: "all"), new StaffId(), Token, false);

            Assert.Equal(First, Assert.Single(emailPage.Items).Id);
            var firstEntry = emailPage.Items.Single(item => item.Id == First);
            var firstContact = Assert.Single(firstEntry.Contacts, contact => contact.Id == firstEmail);
            Assert.Equal("first@synthetic.test", firstContact.Value);
            var secondEntry = linkPage.Items.Single(item => item.Id == Second);
            var secondContact = Assert.Single(secondEntry.Contacts, contact => contact.Id == secondEmail);
            Assert.Equal("second@synthetic.test", secondContact.Value);
            var linkEntry = Assert.Single(linkPage.Items);
            Assert.Equal(Second, linkEntry.Id);
            var linkContact = Assert.Single(linkEntry.Contacts, contact => contact.Id == link);
            Assert.Equal(link, linkContact.Id);
            Assert.Equal("link", linkContact.Format);
            Assert.Equal("telegram", linkContact.Icon);
            Assert.Equal("https://profile.example.test/second", linkContact.Value);
        }, async database =>
        {
            using var protector = new PersonalDataProtector("test", new Dictionary<string, string>
            {
                ["test"] = Convert.ToBase64String(Enumerable.Repeat((byte)29, 32).ToArray())
            });
            var protection = new ClientDataProtection(protector);
            await database.Query("""
                INSERT INTO public.contact_kinds(id,name,format,icon,conversion) VALUES
                    (@firstEmailKind,'Synthetic email first','email','mail','email'),
                    (@secondEmailKind,'Synthetic email second','email','mail','email'),
                    (@linkKind,'Synthetic profile','link','telegram','link');
                INSERT INTO public.client_contacts(id,client_id,kind_id,protected_value,is_primary) VALUES
                    (@firstEmail,@first,@firstEmailKind,@firstValue,true),
                    (@secondEmail,@second,@secondEmailKind,@secondValue,true),
                    (@link,@second,@linkKind,@linkValue,true);
                """).WithParameter("firstEmailKind", firstEmailKind).WithParameter("secondEmailKind", secondEmailKind)
                .WithParameter("linkKind", linkKind).WithParameter("firstEmail", firstEmail).WithParameter("secondEmail", secondEmail)
                .WithParameter("link", link).WithParameter("first", First).WithParameter("second", Second)
                .WithParameter("firstValue", protection.ProtectValue(new(First), new(firstEmail), "first@synthetic.test"))
                .WithParameter("secondValue", protection.ProtectValue(new(Second), new(secondEmail), "second@synthetic.test"))
                .WithParameter("linkValue", protection.ProtectValue(new(Second), new(link), "https://profile.example.test/second"))
                .ExecuteAsync(Token);
        });
    }

    [Fact]
    public async Task Read_DefaultPagination_UsesTenRowPages()
    {
        await WithStore(async store =>
        {
            var page = await store.ReadAsync(new(), new StaffId(), Token, false);

            Assert.Equal(10, page.PageSize);
            Assert.Equal(2, page.TotalCount);
        });
    }

    [Fact]
    public async Task Read_ArchiveAndSourceFilters_ReturnsOnlyMatchingProfiles()
    {
        await WithStore(async store =>
        {
            var withSource = await store.ReadAsync(new(SourceId: Source), new StaffId(), Token, false);
            var withoutSource = await store.ReadAsync(new(WithoutSource: true), new StaffId(), Token, false);
            var archived = await store.ReadAsync(new(Archive: "archived"), new StaffId(), Token, false);

            Assert.Equal(First, Assert.Single(withSource.Items).Id);
            Assert.Equal(Second, Assert.Single(withoutSource.Items).Id);
            Assert.True(Assert.Single(archived.Items).IsArchived);
            Assert.Empty(archived.Items[0].Contacts);
        });
    }

    [Theory]
    [InlineData("asc")]
    [InlineData("desc")]
    public async Task Read_NullableSort_KeepsMissingValuesLast(string direction)
    {
        await WithStore(async store =>
        {
            var page = await store.ReadAsync(new(Archive: "all", Sort: $"source:{direction}"), new StaffId(), Token, false);

            Assert.Equal(First, page.Items[0].Id);
            Assert.All(page.Items.Skip(1), item => Assert.Null(item.SourceName));
        });
    }

    [Fact]
    public async Task Read_MultipleSortColumns_UsesRequestedPriorityBeforeStableIdentifier()
    {
        await WithStore(async store =>
        {
            var byCreation = await store.ReadAsync(new(Sort: "source:asc,createdAt:desc"), new StaffId(), Token, false);
            var byName = await store.ReadAsync(new(Sort: "source:asc,name:asc,createdAt:desc"), new StaffId(), Token, false);

            Assert.Equal([First, Second], byCreation.Items.Select(item => item.Id));
            Assert.Equal([Second, First], byName.Items.Select(item => item.Id));
        }, async database =>
        {
            await database.Query("UPDATE public.clients SET source_id=@source, last_name=CASE WHEN id=@first THEN 'Zulu' ELSE 'Alpha' END WHERE NOT is_archived")
                .WithParameter("source", Source).WithParameter("first", First).ExecuteAsync(Token);
        });
    }

    [Theory]
    [InlineData("source:asc")]
    [InlineData("")]
    public async Task Read_EqualOrAbsentSortValues_UsesIdentifierWithoutHiddenExtraSort(string sort)
    {
        await WithStore(async store =>
        {
            var page = await store.ReadAsync(new(Sort: sort), new StaffId(), Token, false);

            Assert.Equal([First, Second], page.Items.Select(item => item.Id));
        }, async database =>
        {
            await database.Query("UPDATE public.clients SET source_id=@source, last_name=CASE WHEN id=@first THEN 'Zulu' ELSE 'Alpha' END WHERE NOT is_archived")
                .WithParameter("source", Source).WithParameter("first", First).ExecuteAsync(Token);
        });
    }

    [Fact]
    public async Task Read_ArchiveStatusSort_OrdersActualArchiveFlagThenRequestedName()
    {
        await WithStore(async store =>
        {
            var page = await store.ReadAsync(new(Archive: "all", Sort: "status:desc,name:desc"), new StaffId(), Token, false);

            Assert.True(page.Items[0].IsArchived);
            Assert.Equal([Second, First], page.Items.Skip(1).Select(item => item.Id));
        });
    }

    [Fact]
    public async Task ReadOptions_ArchivedContactKind_RemainsAvailableForHistoricalFilters()
    {
        await WithStore(async store =>
        {
            var options = await store.ReadOptionsAsync(Token);

            var source = Assert.Single(options.Sources);
            Assert.Equal(Source, source.Id);
            Assert.True(source.IsArchived);
            var kind = Assert.Single(options.ContactKinds);
            Assert.Equal(Kind, kind.Id);
            Assert.True(kind.IsArchived);
            Assert.Equal("phone", kind.Icon);
            Assert.Equal("phone", kind.Conversion);
        }, database => database.Query("UPDATE public.client_sources SET is_archived=true WHERE id=@id")
            .WithParameter("id", Source).ExecuteAsync(Token));
    }

    private async Task WithStore(Func<ClientDirectoryStore, Task> scenario, Func<Database, Task>? setup = null)
    {
        var connectionString = await fixture.CreateDatabaseAsync(Token);
        await using var dataSource = NpgsqlDataSource.Create(connectionString);
        var database = new Database(dataSource);
        await database.Query("""
            CREATE TABLE public.calendar_meetings(id uuid PRIMARY KEY, staff_id uuid NOT NULL, service_id uuid,
                starts_at timestamptz, duration_minutes smallint NOT NULL DEFAULT 60);
            CREATE VIEW public.calendar_visible_meetings AS SELECT * FROM public.calendar_meetings;
            CREATE TABLE public.calendar_meeting_participants(meeting_id uuid NOT NULL, client_id uuid NOT NULL,
                status text NOT NULL DEFAULT 'scheduled');
            CREATE TABLE public.calendar_results(meeting_id uuid NOT NULL, client_id uuid NOT NULL, amount numeric NOT NULL);
            CREATE VIEW public.calendar_active_results AS SELECT * FROM public.calendar_results;
            """).ExecuteAsync(Token);
        var schema = await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "Schema", "0001_CreateClients.sql"), Token);
        await database.Query(schema).ExecuteAsync(Token);
        var contactIcons = await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "Schema", "0024_AddContactKindIcons.sql"), Token);
        await database.Query(contactIcons).ExecuteAsync(Token);
        foreach (var migration in new[] { "0002_CreateImportMappings.sql", "0003_CreateClientNotesHistory.sql", "0008_CreateStaffPermissions.sql", "0025_AddContactKindConversions.sql" })
        {
            var sql = await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "Schema", migration), Token);
            await database.Query(sql).ExecuteAsync(Token);
        }
        await database.Query("DELETE FROM public.contact_kinds").ExecuteAsync(Token);
        await database.Query("ALTER TABLE public.client_sources ADD COLUMN is_archived boolean NOT NULL DEFAULT false").ExecuteAsync(Token);
        var workState = await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "Schema", "0014_UnifyClientWorkState.sql"), Token);
        await database.Query(workState).ExecuteAsync(Token);
        var nameSimilarity = await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "Schema", "0015_EnableClientNameSimilarity.sql"), Token);
        await database.Query(nameSimilarity).ExecuteAsync(Token);
        var fragmentSearch = await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "Schema", "0017_AddClientNameFragmentSearch.sql"), Token);
        await database.Query(fragmentSearch).ExecuteAsync(Token);
        var wordBoundaries = await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "Schema", "0018_RespectClientNameWordBoundaries.sql"), Token);
        await database.Query(wordBoundaries).ExecuteAsync(Token);
        using var protector = new PersonalDataProtector("test", new Dictionary<string, string>
        {
            ["test"] = Convert.ToBase64String(Enumerable.Repeat((byte)29, 32).ToArray())
        });
        var protection = new ClientDataProtection(protector);
        await database.Query("""
            INSERT INTO public.client_sources(id,name) VALUES (@source,'Synthetic source');
            INSERT INTO public.contact_kinds(id,name,format,is_archived,icon,conversion) VALUES (@kind,'Synthetic phone','phone',true,'phone','phone');
            INSERT INTO public.clients(id,first_name,last_name,birthdate,source_id,created_at,is_archived) VALUES
                (@first,'First','Alpha','2000-01-01',@source,'2026-11-01T21:00:00Z',false),
                (@second,'Second','Beta',null,null,'2026-11-01T20:59:59Z',false),
                ('019a2c63-8c00-7000-8000-000000000003','Third','Gamma',null,null,'2026-11-03T21:00:00Z',true);
            """).WithParameter("source", Source).WithParameter("kind", Kind)
            .WithParameter("first", First).WithParameter("second", Second).ExecuteAsync(Token);
        var contact = Guid.Parse("019a2c63-8c00-7000-8000-000000000031");
        var otherContact = Guid.Parse("019a2c63-8c00-7000-8000-000000000032");
        await database.Query("""
            INSERT INTO public.client_contacts(id,client_id,kind_id,protected_value,protected_comment,is_primary)
            VALUES (@id,@owner,@kind,@value,@comment,true),(@otherId,@otherOwner,@kind,@otherValue,null,true);
            """).WithParameter("id", contact).WithParameter("owner", First).WithParameter("kind", Kind)
            .WithParameter("value", protection.ProtectValue(new(First), new(contact), "+7 999 000 00 00"))
            .WithParameter("comment", protection.ProtectComment(new(First), new(contact), "Synthetic comment"))
            .WithParameter("otherId", otherContact).WithParameter("otherOwner", Second)
            .WithParameter("otherValue", protection.ProtectValue(new(Second), new(otherContact), "+7 (900) 123-45-67"))
            .ExecuteAsync(Token);
        if (setup is not null) await setup(database);
        await scenario(new(database, protection));
    }
}
